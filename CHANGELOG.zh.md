# rho 更新日志

本项目的所有重要变更都记录在这个文件中。

格式基于 [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)。

## [Unreleased]

### 变更

- **整数：无损扩宽，与字面量法则的审计修正**——`byte` 值扩宽到 `i32`
  或 `i64`，`i32` 值扩宽到 `i64`，`f32` 值扩宽到 `f64`——只要它流入
  更宽的槽位：`+ - * / %` 或比较（`< <= > >= == !=`）的任一操作数、
  移位的左侧（计数本身永不扩宽——裸字面量计数保持自己的 `i32`，因此
  `b << 1`（`b: byte`）是无掩码的 i32 移位）、实参、`let` 或赋值的值、
  返回值、字段初始化器、块尾（`if` 把各臂统一到更宽的宽度）。插入的
  扩宽不会改变值，只改变宽度。边界保持：整数与浮点从不隐式混用（失配
  错误点名转换），`char` 与整数从不混用，按位三个 `&`/`|`/`^` 两侧
  同型（失配错误提示转换），泛型 `T` 精确固定（不穿过 `T` 扩宽），集合
  要求元素类型精确一致，复合赋值只把值扩宽进槽位，收窄仍用 `as` 显式
  完成，只靠扩宽才可达的重载成员输给任何精确匹配的成员——两个都只靠
  扩宽才可达的成员是歧义（E0205），绝不悄悄选一个。同时，
  **`Bytes.get(i)` 回答 `byte`**（`getUnchecked(i)` 与 `b[i]` 读同，
  即 `for b in bytes` 一直给出的值）：读取无需转换即可进入 `i32` 槽位
  或表达式，而想要 i32 宽度的位置——按位操作数、索引算术——现在写出
  `as i32`（std 已全面迁移；亮度加权与 CRC 形状带着说明缘由的显式
  宽度与注释）。字面量法则失去 i32 回绕窗口：超出其标注类型有符号
  范围的字面量是点名该范围的 E0200（`2147483648` 是错误，不再是
  `-2147483648`；十六进制位模式等 `u32`），并且一元负号在范围检查
  之前折入整数字面量，所以最小值可以直接书写——`-2147483648` 与
  `-9223372036854775808i64` 均可编译（`-9223372036854775807i64 - 1`
  的写法在旁边继续有效）。被扩宽变得多余的转换是 **W0212**
  （`redundant-widening-cast`）：当值在该处已经扩宽到（或已经携带）
  转换的目标时，`rho lint` 与语言服务器报告它，修复删除 ` as T` 文本
  且绝不触碰删除范围内的注释；普通编译保持无警告。钉住：
  `tests/language/widening.test.rho` 让验收行穿过真实管线
  （`.len()`/i64 混合、`Bytes.get` 的 i32 槽位、最小值的值、重载
  排名、泛型精确性），编译器套件新增扩宽边界普查与重写的字面量范围
  块，LSP 套件钉住 W0212 的发布与其代码动作删除，claimcheck 注册表
  以 `lit/i32-wrap-window-reject`、两个最小值探针、七个 `widen/*`
  探针与 `lint/redundant-widening-cast` 换下 `lit/i32-wrap-window`，
  `docs/errors.md` 已重新生成（49 个代码）。spec 的类型系统一节及其中文
  孪生陈述新法则。
- **站点 Chrome 腿的钉值，对照快速循环看不见的那些落地重新测量** ——
  站点的 Chrome 页面测试骑在浏览器套件上，所以 canvas 落地与 fill40b
  的 std/lru、std/log、std/xml（发布的 std 单元现为 56 个）、docs50
  落地的迁移指南与速查表、prim3 的内建基元注册表文档，各自在旧钉值
  下落地。逐项重测，每个移动的钉值都写明加入者：api 页文档围栏数
  149 → 157（canvas 1、log 5、lru 1、xml 1）；载荷扫荡 52 个
  `?std=` 到达 / 537 个唯一 / 54 个多文件 → 56 / 567 / 58，每个载荷
  仍在到达时编译通过；api 页分区数与卡片数 53 → 57、52 → 56；std
  单元块总量 874.60 → 920.88（< 960，四个新单元块）；api 块越过其
  160 顶到 160.09（< 168 —— `Weak.new`/`upgrade` 与
  `fromBits`/`fromBytes` 的文档段加入）；搜索索引越过其 95 顶到
  95.80（< 102 —— 基元注册表文档）；run worker 越过其 6 顶到 7.18
  （< 8 —— canvas 落地的 `rho_canvas` extern 组加入运行路径，正如此
  前 clock 落地的 `rho_clock`）；regex 单元块越过陈旧的 23 顶到
  23.01（< 24 —— 内联枚举落地把它的单元格搬到 Slot/Cell）；更新日志
  页的类别清单长出 Unreleased 的第二个 Deprecated（std/test 的自由
  函数包装，依 spec/versions.md 的弃用法则）；手机宽度的抽屉携带
  九页的 Docs 面板（15 条链接）；键盘游走的第二个面板停靠点是迁移
  指南。钉值之外的页面修复——文案更新漏掉的静态回退（每页的无 JS
  文本必须是词典的英文）：指南的内存段落改用 `Weak[T]` 拼写；指南的
  模块段落补上 `std/canvas` 的 extern 分句；FAQ 的循环卡片改为
  `.upgrade()`；速查表的方法注记去掉 `<code>?</code>` 里多余的
  空格；示例画廊的内存导语与 weak 示例的静态标题也改用 `Weak[T]`。
- **调试器落地：插桩的 `debug = "full"` 构建与 `rho-dap` Debug Adapter
  Protocol 适配器（todo 42 的第 2、3 阶段，叠在第 1 阶段的影子栈回溯
  之上）** —— rho.toml 的 `[build]` 节里 `debug = "full"` 即插桩构建：
  保留 `debug = true` 的一切（debug_assert 检查、溢出陷阱、影子调用
  栈），再加调试器这一条腿，分三块。 lowering 在每个语句边界——语句
  执行之前，于是停止时读到的是该语句即将看到的值，而 `let` 自己的绑
  定在其自身边界上尚不可见——插入一次对合成 extern `rho_debug.step`
  的零参调用，并记录每个站点的跨度与该处可见的局部（最内层作用域优
  先，被遮蔽的名字解析到最内层绑定；标量、堆指针以及被装箱的
  `let mut` 捕获的值参与溢出，组类型与 v128 局部从不参与）。emitter
  把每个站点的可见局部溢写进函数的帧影子块——8 字节槽，排在计数区
  之后，装箱单元的值按值自身的宽度读出——写入 (frame, stmt) 头部
  id，并把整个布局拼写进 `rho_debug` 自定义节（JSON：区域的绝对基
  址，每个帧的 id、函数名、块基址、可溢出局部的名字、槽位、宽度与
  rho 类型，以及语句站点及其源码跨度）。step 调用搭乘普通 extern 调
  用机器——每个 IR pass 都把它当作其他任何 void extern 调用——只有
  一条拒绝：内联器让带戳的被调函数保持为调用，因为拼接进来的副本会
  以调用者的名字执行并发出调用者的帧 id，停止点被错误归属，且所有武
  装在被调站点上的断点永远打不中。manifest 的 `build.debug` 放宽为
  `boolean | "full"`，解析接受该写法，且 `"full"` 与 `true` 一样隐含
  alloc-log。宿主按 clock 的法则绑定该导入：编译器的 `run()` 收
  `debug: { step }`（每边界一个 `DebugStepEvent`——frame、stmt 与实
  例的内存——回调阻塞即暂停模块，断点法则），模块带 step 站点而无观
  察者时绑定为无操作；`rho run`/`rho test` 同样如此，于是没有调试器
  附着时插桩模块全速运行，且 `--extern` 不能覆盖该命名空间
  （`rho_debug` 与 `wasi_snapshot_preview1`、`rho` 一同成为宿主自供
  的命名空间）。`--wasmtime` 按名拒绝插桩构建——钩子需要进程内引
  擎，oom-hook 法则。第 2 阶段的验收随设计落地：钩子在每次插桩运行
  上绑定，且插桩模块像普通 debug 构建一样运行——同结果、同 stdout、
  同导出面——`rho_debug` 节是唯一的增量；没有语句边界的程序不收集
  站点、不加 extern，与普通 debug 构建保持字节一致。适配器
  （`rho-dap`，在 `@play-rho/lsp`）以 Content-Length 分帧在 stdio 上
  说 Debug Adapter Protocol：initialize/launch、按源码行的断点（对语
  句站点验证，未验证的行点名缘由）、configurationDone、
  threads/stackTrace/scopes/variables（局部从溢写槽解码——标量按
  值，string 读堆对象，集合与复合按类型概要）、evaluate（按名求帧内
  可见局部——不假装编译型语言有运行期求值器）、continue/next/
  stepIn/stepOut（三种步进搭乘 debug 构建的影子栈深度），以及
  disconnect/terminate 对；模块的 stdout 以输出事件流出。被调试程序
  跑在 `worker_threads` 工作线程里，其 step 导入停在 `Atomics.wait`
  ——主线程经由 SharedArrayBuffer 控制通道唤醒它并读它的内存——停
  住的被调试程序不在主线程持有任何状态；会话核心（`DebugSession`）
  与协议层（`DapServer`）浏览器安全且与传输无关，正是 playground 第
  4 阶段面板要驱动的接缝。VS Code 集成以 launch 形态交付——
  `{"type": "rho", "request": "launch", "program": "app.rho"}`（客户
  端自带文本时用 `source`/`path`）——记录在适配器上，并在指南的调
  试卡片旁；线上协议本身由 lsp 套件的 DAP 客户端桩测试钉住（真适
  配器、真会话、真工作线程被调试程序：断点停止、局部、三种步进、
  evaluate、输出流、退出——与之相比完整的 VS Code 调试会话测试不
  成比例，扩展自己的编辑器测试仍守其车道）。测试：
  `tools/debug-step.test.mjs` 钉住边界语义、溢写（含装箱 i64 按整宽
  溢出——按指针宽读连校验都过不了）、节的形状、内联器的帧法则、无
  操作运行与只在 "full" 下的节增量；lsp 套件的 `debug-dap.test.ts`
  端到端钉住协议线上行为；claimcheck 探针
  （`debug/step-hook-presence`、`debug/step-noop-run`、
  `debug/step-absent-plain-debug`）经真实管线把关导入面、无操作完成
  与普通 debug 之缺席。
- **std/test 长出 `mut self` 方法形态与泛型 `eq[T]`** —— 套件过去把值
  逐调用穿线传递（`let s = test.suiteNew(); let s = test.eqI32(s,
  "add", 3, 4);`），那是语言还没有 `mut self` 时的写法。现在检查即方
  法：`let mut s = test.suite(); s.eqI32("label", want, got);` ——
  `suite()` 构造套件，每个检查（`isTrue`、`eqBool`、`eqI32`、`eqI64`、
  `eqStr`、`eqBytes`、`eqF64`、`approx`）与每个判定（`failed`、
  `checked`、`report`、`exitCode`）都落在接收者上，套件就是那一个对
  象：每个别名都看得见计数前进。与之同来的 **`eq[T]`** 是语言 `==`
  之上的泛型相等检查：内建结构相等按值比较（各基元、string、Bytes、
  元组与数组），带用户 `impl Eq` 的类型用 impl 自己的法则——结构体、
  元组与枚举无需 `Show` 即可钉住检查；失败行经 Show 渲染两侧
  （`label: want P { x: 1, y: 2 }, got P { x: 3, y: 4 }`）；`f64` 在此
  保留纯 IEEE `==`（没有 NaN 条款——可能遇上 NaN 的比较仍走 eqF64 或
  approx）。方法不能携带自己的类型参数，所以 `eq[T]` 与 `eqShow` 仍
  是就地记录的模块函数——接收者写法 `s.eq("label", want, got)` 走语
  言的「接收者优先」落到模块函数上，行为与方法调用完全一致。
  `approxF64` 与 `ulpDiff64` 不变。单元升至 1.1.0；驱动以方法形态运
  行并逐字符钉住泛型检查（含就地计数），每个
  `tests/examples/*.test.rho` 套件与示例树（`examples/60-test.rho`、
  示例项目各自的 `src/*.test.rho`）都拼写方法形态。
- **错误约定（todo 30）收官：风格指南的错误法则补上树中真实的两条
  许可，std 套件钉住字符串错误普查，展示链示例迁移到本地枚举形状**
  —— 对照 spec/style.md 四部分法则的审计结果：std 的 29 个错误类型
  （11 个多形状枚举、18 个单一形状结构体——字段携带理由，位置存在
  时也携带位置）全部是 `pub`；每个返回 `Result` 的单元，其错误要么是
  自己的类型，要么是被
  桥接/转述的类型；五座 `From` 桥（svg/design ← geom、image ←
  inflate、audio ← dsp、codec ← io）承担着全部跨越点；单元里仅有的
  `Result[_, string]` 拼写都骑在 `///` 文档围栏的 `main` 上，教的
  恰是这个形式。三件事收官本条目：spec/style.md 的错误第一条现在
  写明树中实际发布的形状——失败共享一种形状的单元，以 `pub` 结构体
  回答，字段携带理由、位置存在时也携带位置，用结构体模式匹配；
  第二条补上「不充实」许可：扩展另一单元表面的单元
  可以直接回答那个单元的错误类型（std/bits 骑 bytesio 的 `BioErr`；
  std/font 的 `pathPoly` 游走恰在 std/geom 的扁平化器拒绝时拒绝，
  回答 `GeomErr`）——两者都在 spec/zh/style.md 里有中文孪生；std
  套件新增错误普查（任何单元不得在文档围栏之外返回字符串错误
  `Result`——扫描先剔除 `///` 行再读拼接后的余文，被格式化器折行的
  类型无处可藏；且单元声明的每个错误类型都必须是 `pub`）；示例
  examples/39-csv-to-json——三单元链（csv、parse、json）——拆掉
  三个 `mapErr` 适配器，换成局部 `AppErr`：每个单元一个变体、各配
  一座 `From` 桥，不动点的拒绝另有 `RoundTrip` 变体——裸 `?` 的
  跨越点在任何一桥缺失时直接编译失败，失败行经合成的 Show 报告
  （`error: Csv(csv.CsvErr { … }) at 39-csv-to-json.rho:24:14`，已
  用失败形状的一次运行手工钉住）；examples 测试腿钉住链的形状
  （代码中无 `mapErr`、`main` 回答 `Result[i32, AppErr]`、每个被提升
  的单元恰一座桥），示例的运行逐字节不变（stdout 未变，退出码 150）。
- **README 成为入口页——1,379 行变为 353 行**——内容与动机、两段可编译
  的示例（fib 示例与一段 `?` / `Result` / 格式规约程序）、安装与上手、
  以 `rho help` 为手册的工具一览、tarball 配方与链接。参考资料各归其位：
  能用清单链接 [docs/status.md](docs/status.md)（它本就是 claimcheck
  生成的页面），安全契约安家于网站的 spec 页，std 表安家于网站的 std
  参考，而长法则——导入与依赖、std 作为内建依赖的解析顺序、边界与构建
  档案——住在 [spec/overview.md](spec/overview.md)、interop 页与
  `rho help <command>`。原则段落逐字采纳章程的法则：WebAssembly 是目标，
  而不是多个目标中的第一个——不计划任何原生后端。防漂移夹具按更小的
  页面重新对位：`tools/readme.test.mjs` 钉住两段示例的结果与九个
  tarball 的配方，语法索引的 readme 标记恰好覆盖 README 实际携带的内容
  （spec 关键字继续钉住每个构造），网站测试的安全哨兵只钉 spec 页，
  路线图阶段 11 一行与循环诊断的原因文案指向新家（`docs/errors.md`
  已重新生成）。
- **内建原语仅限 std 使用；对外表面一律驼峰**——蛇形命名的运行时原语
  （`array_new`、`str_from_bytes`、`weak_new`、`f64_from_bits` 及其同族）
  现在只在项目加载器按 `std` 依赖解析出的文件内可解析；在其它任何地方
  该名字都按未定义拒绝（E0205），并在消息里给出驼峰拼法，因为每个原语
  都有用户表面的孪生形式。在隐藏它们之前，缺失的驼峰孪生先行落地：
  `Weak.new(v)`、`w.upgrade()`（`Weak[T]` 的方法表面）、`f64.fromBits(b)`、
  `f32.fromBits(b)`、`string.fromBytes(b)` 与 `string.fromBytesLossy(b)`
  加入了既有的静态形式与构造糖；`Weak[T]` 成为弱引用类型的唯一拼法
  （小写的 `weak[T]` 形式以点名 `Weak[T]` 的针对性错误拒绝）；
  `rho doc --builtins` 的 Functions 一节恰好只列出 `print`、`println`、
  `eprint`、`eprintln`、`readLine`、`assert`、`debug_assert` 与
  `unreachable`——原语移入独立的运行时注册表，记录在新建的
  spec/internals/primitives.md。命名法则写入 spec/style.md（用户可见的
  名字是驼峰或大驼峰；蛇形命名属于运行时原语，永不对用户可见），
  代码树中用户代码的原始调用点已迁移到新表面（examples、tests/syntax、
  lab kernels、claimcheck 注册表的探针——新增仅限 std 的拒绝钉与一次
  驼峰表面的端到端运行），std 自身的调用也移到了表面拼法上。
- **trait impl 现在恰好只携带 trait 的要求——多余的方法在 impl 处被
  拒绝（E0222），它曾让检查器崩溃的泛型 impl 崩溃也随之消失**——
  `impl Trait for Type`（以及泛型模板 `impl Trait for Type[T]`）声明
  了 trait 未要求的方法时即被拒绝：诊断点名该方法与 trait 的要求集，
  并指出固有 impl 的修法（`把 'extra' 移入固有 'impl P'`）；该方法不
  再注册到类型上，调用它的调用点读到的是普通的「无此方法」错误
  （E0206），而不是检查器泛型 trait 方法物化器抛出的 `TypeError`——
  其要求查找（`find(...)!`）恰好在这个形状（带多余成员的泛型 impl，
  然后调用它）上会落空，现已加护栏。这条法则本就是 spec 的——trait
  是全部契约，impl 里不属于要求的东西一概不收——如今在两种 impl 形
  态上都成立；诊断给出的修法可以编译（方法移入 `impl P` /
  `impl W[T]`，作为普通方法工作），算子 trait、`From`、`Drop`、Show
  与 json 树的合成保持原样，普查测试以可编译的复现程序钉住 E0222
  （`docs/errors.md` 已重新生成；claimcheck 注册表新增
  `trait/impl-extra-method-refused` 与
  `trait/impl-extra-method-generic-refused`）。
- **字符串模板：格式说明语法的更宽表面，与十进制读法** ——
  `"${expr:spec}"` 长出了数字法则一直想要的旋钮：对齐字母 `>` 与 `^`
  加入 `<`（居中把补齐量的一半放在左边、其余放在右边；字符串与
  `bool`/`char` 的素形式默认左对齐，直到显式的 `>` 把它们右对齐——
  正是示例一直钉住的 Spec 默认）、每三位一组的逗号 `,`，位于符号与
  任何进制前缀之后（`1234567:,d` 是 `1,234,567`、`200byte:,b` 是
  `11,001,000`）、进制前缀旗标 `#`（`255:#x` 是 `0xff`，补零落在其后：
  `255:0#8x` 是 `0x0000ff`）、按精度舍入精确数字的指数类型 `e`/`E`
  （`12345.678:.2e` 是 `1.23e4`），以及动态宽度或精度——`${expr}`——
  任意运行期求值的 `i32` 表达式，不设界，而字面数字串保持其
  1024/27 上界。旋钮按 Rust 的顺序读取（`<` `>` `^`、`+`、`0`、`,`、
  `#`、宽度、`.prec`、类型），每个元素至多一次，放错位置即在其字符处
  报 E0100，检查器拒绝每个类型不接受的说法（E0200）：对 `bool` 用
  `,`、`#` 没有进制类型、动态部分不是 `i32`。与之同来的还有
  **`fmt.roundHalfAway(v, digits)`**——回答眼睛问的十进制问题：能读
  回 `v` 的最短十进制——正是模板拼出的数字——在该数位上舍入，平局
  远离零，结果是最接近该十进制的 f64（`roundHalfAway(2.675, 2)` 是
  `2.68`，而 `${2.675:.2}` 是 `2.67`，因为二进制的 2.675 其实是
  2.674999...；`-0.5` 在 0 位舍到 `-1`，带符号的零原样通过，nan 与
  无穷原样返回）。std/fmt 升至 1.4.0；语言测试新增
  `tests/language/string-templates.test.rho`，claimcheck 注册表新增
  默认法则、旋钮与 roundHalfAway 探针。
- **默认浮点文本改为类 Rust-Debug 的版式** —— 数字仍是 Dragon4 的
  最短可往返形式，但版式法则变了：当首位数字的十进制指数落在 -4..15
  之内用定点，其之外用科学版式 `d[.ddd]e[-]exp`（无 `+`，无补零），
  且定点版式中的整数值带着结尾的 `.0` —— `1.0` 打印为 `1.0`（不再是
  `1`），`-0.0` 保留符号，`3.5` 不变，`1e-4` 打印为 `0.0001`、`1e-5`
  打印为 `1e-5`、`1e15` 打印为 `1000000000000000.0`、`1e16` 打印为
  `1e16`，`1e21` 仍是科学形式。浮点的文本从此绝不会读成整数的。
  JSON 自身的数字法则不受影响（`2.0` 仍序列化为 `2`）。编译器的
  最短数字预言机遵循新版式，指数切换点皆有钉住（`1e-4`/`1e-5`/
  `1e15`/`1e16`），std、示例、showcase 与站点之间每一个打印浮点的
  钉子都移到了新的拼法上。

- **`rho test` 在 worker 线程上并行运行文件，并带每文件超时** —— 旧
  运行器逐个执行文件，挂住的测试会挂住整个套件，大套件也要串行付墙钟
  时间。文件现在跑在线程池上——每条 lane 一个线程，宽度如机器的核数
  （`os.availableParallelism()`，以文件数封顶）——每条 lane 让它的
  worker 跨文件存活（引擎导入每 lane 只付一次），文件杀死 worker 时就
  地替换。每个文件的裁决仍是同一 `runOneTest` 计算，同一引擎、同一
  输出法则：裁决行按发现顺序（排序后的路径）打印，此前所有文件的裁决
  一旦出齐就立即出现，输出读起来与串行运行完全一致，退出状态仅在全部
  文件通过时为 0。**`--timeout S`**（默认 60，`--timeout 0` 关闭）限定
  每个文件的整个运行，连编译在内：时限过后仍在运行的文件，其 worker
  被终止——这是 wasm `loop {}` 无法越过的唯一中断——并指名失败
  （`✘ <文件> — timed out after Ss`），杀死前打印的 stdout 缩进显示在
  该行之下；`--wasmtime` 下外部引擎自己的 spawn 在同一时限自尽，没有
  引擎能越过限制挂住。**`--coverage`** 目前接受即拒绝：等调试段携带
  每语句计数器之后，它才会以 LCOV 摘要报告每语句行覆盖；在那之前该
  旗标指名失败，绝不悄悄忽略它运行。构建出的 cli.js 现在仅在作为入口
  脚本时执行命令（worker 以模块身份导入其引擎），`--timeout` 与
  `--coverage` 进入 help↔parser 交叉检查；新的 `testrun.test.mjs` 钉住
  乱序完成下的有序裁决、超时指名与部分输出、并行下的 filter/list，以
  及 wasmtime 裁决。

- **递归上限改为栈字节预算，不再按调用计数** —— 旧的深度检查只数调用，
  不论帧大小一律在 5000 触发，于是帧重的程序先死在引擎自己的栈上：
  帧重的递归抛出的是 V8 的裸 `RangeError: Maximum call stack size
  exceeded`（`wasm://` 栈），而不是 rho 的记录；`std/json` 也不得不
  改写成显式栈状态机来避开它。检查现在按字节计费：发射时测量每个
  函数的帧——它的槽位加它发出的函数体的操作数栈峰值深度（对字节做
  机械遍历，`scanBodyMaxStack`），再加一笔 448 字节的固定开销，代表
  引擎自身每帧的成本——序言把这一大小记入一个可变全局量，当计费将
  越过预算时以 kind 4 陷阱，每条返回路径冲销同一大小。陷阱读作
  `error: stack budget exceeded (used 520192 of 524288 bytes) at
  fib.rho:3:3`，指名溢出函数的声明——在 Node、JavaScriptCore 与
  wasmtime 上都是 rho 的记录，而旧检查会让引擎抢先。默认预算
  524288（512 KiB），是三引擎最小原生栈（wasmtime 的 512 KiB fiber
  栈是下限）减去余量；`rho.toml [build] stack-budget = N` 以字节设定，
  `stack-budget = 0` 关闭检查（编译器 API 写作 `stackBudget: false`）。
  同样的默认预算下，帧轻的递归现在能跑到约 900 帧，帧重的约 230 帧
  就停下——这是测量出来的，不是假设：编译器套件钉住了比例律（预算
  翻倍，可容纳帧数翻倍）、轻帧与重帧的差距、以及刻意小预算下每条
  早退路径的冲销平衡。**`depth-limit` 移除**：清单键与 `--depth-limit`
  旗标都会被拒绝并指名替代（`'depth-limit' was renamed to
  'stack-budget'`），编译器选项是 `stackBudget`。`main` 与各导出仍然
  重置计数器，陷阱后的重入依旧干净。

### 新增
- **std/image 1.2.0：媒体填充件——盒式模糊、形态学、直方图、YUV 与双三
  次重采样** —— 既有 RGB8 表面之上的五组纯 rho 内核，全部只增不改
  （RGB8/RGBA API 与每一条既有钉住都逐字节不变）。`blurBox` 是可分离
  的两遍盒式模糊：行和与列和保持精确整数，结尾只除一次——延迟除法法
  则使两遍答案与直接的二维盒式求和逐位相同（钉了两处：驱动内对照驱动
  自己的朴素 `boxDirect` 走查，tools/std.test.mjs 里对照 JS 直接神谕；
  半径 0 是新拷贝恒等，滑动窗口让每遍每像素的工作量保持 O(1)）。
  `erode3x3`/`dilate3x3` 是 `convolve3x3` 所读的同一边缘钳位 3x3 窗口
  上的逐通道最小/最大，`open3x3`/`close3x3` 是它们的复合——边界法则
  手工钉住（腐蚀只留下实心正方形的中心像素，膨胀淹满整场，开运算把正
  方形精确恢复，闭运算留住洪泛；常量图过这四个函数原样不变；开运算杀
  掉孤立亮点，闭运算填平孤立暗洞）。`histogramGray`/`histogramRgb` 是
  固定 256 桶的计数（灰度桶沿用 toGray 的权重；RGB 桶是三段连续的通道
  游程），每张直方图的总和按构造就是像素数。`yuvFromRgb`/`rgbFromYuv`
  是 16 位定点上的 BT.601 全量程——灰度两端都精确，往返在全部 2^24
  颜色上每通道都落在 1 之内（穷举测量；step-17 扫描把它钉住）。
  `resizeBicubic` 是 `resizeBilinear` 的 Catmull-Rom 孪生——同样的采
  样映射与逐列预计算形状，4x4 钳位邻域按固定的 f64 运算顺序求值，JS
  神谕逐项镜像，网格点精确穿过（恒等缩放逐位复现输入；常量图过放大原
  样不变）。单元升到 1.2.0（只增的次版本）；image/ 探针家族新增五条
  法则探针（模糊可分离性、形态学边界、直方图总数、YUV 往返、双三次网
  格点），全部无泄漏，std.test.mjs 的 image 腿把新的驱动行钉在重算的
  神谕上。
- **诊断码注册表与生成的错误索引——每个代码都有解释，处处可达** ——
  编译器的诊断表现在是机器可读的注册表
  （`@play-rho/compiler/diagnostics`）：每个已分配代码一行，携带稳定短
  名、所属阶段、家族（一个阶段块内一个家族一个代码）、家族覆盖什么、
  代码背后的规则（成因）、修法、一条代表性消息和一个最小 rho 复现程
  序。普查测试钉住每个字段，编译每个复现程序并钉住它恰如其码，遍历编
  译器与语言服务器里每个已编译的触发点（没有注册表条目的触发点让构建
  失败，两个方向都如此），并把每个阶段块保持无洞、下一空闲码由表推导
  出来。分配策略就是代码旁边的数据——`E0001`-`E0009` 词法、`E0100`
  语法、`E02xx` 检查器与项目驱动、`E03xx` 能力与特性（预留给设计分
  配）、`E04xx` 保留、`E0900` 发射、`W02xx` 检查器警告与风格 lint——
  现有代码不变，扩展规则就写在代码所在之处：新规则取新家族码（其块的
  下一空闲号），代码永不复用，一条消息只在修法完全相同时才并入既有代
  码，注册表条目与添加触发点的提交一同落地。索引：`docs/errors.md` 由
  注册表生成（`node tools/gen-errors-page.mjs`），每个代码一个锚点，
  携带注册表文本与复现程序自己的编译输出原文，由新鲜度测试逐字节钉
  住。处处可达：`rho --explain E0200` 在终端打印该行（输入大小写不敏
  感；未知代码拒绝时点出最接近的匹配与保留块），`rho check` 在报告的
  每个代码下点出页面锚点（`docs/errors.md#E0200`，走 stderr，stdout
  保持诊断通道），语言服务器把同一锚点作为「更多信息」链接附在每个诊
  断上。spec 的 Diagnostics 一节（中英）与网站的 spec 页恰好记载已分
  配的集合——普查把它们钉在表上。
- **`std/canvas` —— 宿主的二维画布表面，路线图平台波的第一块绑定** ——
  `rho_canvas` 命名空间下的十一个 extern（`canvasCreateHost`/
  `canvasCloseHost`、尺寸读取、填充/描边的绘制状态与矩形图元，以及
  `canvasPutPixelsHost`/`canvasGetPixelsHost`——把 ImageData 作为普通
  `Bytes` 双向搬运），在 rho 侧包装成一个 `Canvas` 值，其 drop 钩子在
  强引用计数归零时关闭宿主表面。生命周期规则就是这个绑定的法则，写在
  单元头注里并从两侧钉住：像素缓冲是模块拥有的内存，宿主只在调用期间
  读写（裸边界——长度在堆头部 +12，载荷跟在数据指针 +20 之后；便利复制
  层给出同样回答——表面只显示调用那一刻的字节，之后对 rho 缓冲的改动
  不会显现）；对已关闭句柄的每一次调用都按死画布法则作答（宽高为 0、
  绘制原地不动、put/get 假，被拒绝的 `open` 也不例外），单元自身从不
  陷阱。像素以直通（非预乘）RGBA、按行主序自上而下搬运：put 是
  替换（ImageData 法则），填充按 source-over 混合，其中不透明替换与全
  透明空操作在任何宿主上逐位精确。内建软件画布——@play-rho/compiler
  里新增的 `SoftwareCanvas`，带有明述的整数覆盖填充、清晰描边环与精确
  混色法则（每通道一次 Math.round，并列向 +无穷取整）——默认随
  `rho run` 与 `rho test` 提供，且只为声明了该命名空间的模块绑定
  （`rhoCanvasGroupFor`，时钟的法则；其每次运行的表面随实例一并
  attach）；站点的运行路径在真实画布存在之处绑定真实画布（运行 worker
  里的 OffscreenCanvas 表面——worker 没有 document，离屏就是 worker
  绘图的方式——主线程上是页面画布，软件画布兜底），经 playground
  core 的宿主选项接入；`--extern rho_canvas=<module.mjs>` 整组替换。
  `--wasmtime` 拒绝覆盖新命名空间（它无法链接宿主函数，会提前点名拒绝
  那些导入对），extern 缺口消息点名两个内建组，run 帮助长出画布一段。
  示例：`demo/interop/canvas-host/`——一个 TypeScript 工程，其 rho 导出
  经绑定绘制示例场景、往返 ImageData 并对缓冲做盒式模糊，清单的
  `[web.views]` 把每个像素结果标成零拷贝（宿主在模块内存的原地读取
  答案，用 `release(view)` 释放；跳过释放就是 `liveObjects()` 可见的
  泄漏——两侧各钉一半）——对着 `recorded/scene.json` 里的录制场景
  运行，全程无需浏览器（`record.mjs` 既是录制的生成器也是它的漂移
  哨兵），由 `tools/canvas-demo.test.mjs` 端到端验证（构建、录制校验、
  宿主的逐行钉住、`tsc -p .` 收下宿主并拒绝错型调用、`rho run` 报告、
  源文件格式整洁）。钉住：std 驱动 `std/tests/canvas_api.rho` 跑
  ImageData 往返、拒绝法则、填充/混色/描边向量、借用窗口法则与
  「每个打开的表面都被 drop 关闭」的计数（计数表面生成器，
  tools/std.test.mjs 的 `std/canvas` 块，另含十一对导入节形状、无组
  实例化拒绝与死代码消除法则）；CLI 腿
  （`packages/cli/test/canvas.test.mjs`）钉住默认运行的精确像素、
  `--extern` 整组替换（一个全拒绝的 shim 以死画布作答）、`--wasmtime`
  拒绝与 `rho test` 的绑定；四个 claimcheck 探针
  （`canvas/uncalled-extern-no-import`、`canvas/called-names-import`、
  `canvas/pixel-window-roundtrip`、`canvas/blend-half`）经真实管线
  执持法则；能力清单把 canvas 归入其宿主组（docs/status.md 的
  `## canvas`、spec 的导入表面表与其新增的主机画布一节、指南的
  读宿主单元段落）。单元以 1.0.0 发布。
- **结构化 `Map`/`Set` 键——用户类型经由编译器合成的遍历为表供键**——
  键类型法则从六个原始叶子与 `Bytes` 扩大到每个成员都是键类型的复合
  类型：元组、结构体（`value struct` 也在内）与枚举（`Option` 与
  `Result` 也在内）。检查器在 `Map[K, V]`/`Set[K]` 注解处递归检查该
  法则，并为每个键类型合成三个遍历（Show 合成的形状）：`T__key_hash`
  （对成员做 FNV-1a，字符串与 `Bytes` 按内容，枚举先折叠每个变体一个
  独立常量再折其载荷）、`T__key_eq`（逐成员 `==`，枚举按变体对变体
  匹配）与 `T__key_clone`（逐成员重建；字符串共享、`Bytes` 逐字节
  复制、嵌套复合体走自己的遍历）。`value struct` 键在每次操作时逐成员
  装箱为等价的匿名元组——槽位的一个键字像其他堆键一样携带指针，类型
  标签记为键-堆，让释放遍历回收暂存的拷贝；迭代（`for`）解箱进绑定，
  而 `keys()` 拒绝快照（`Array` 装不下一个组）。每次插入深拷贝其键
  （`T__key_clone`），因此之后经由调用者的引用写入不会损坏条目，表
  释放后活跃对象计数归零。拒绝保持 E0207 并各自点名理由：用户
  `impl Eq`（impl 的相等与表的字段遍历哈希可能不一致）、浮点成员
  （浮点的位模式不是它的值）、`dyn`、闭包、`Array`/`Map`/`Set`、
  `weak`、`Slice`、`V128`、`unit`，以及经成员回到自身的形状（没有
  有界的遍历）。运行时新增 `*_c` 操作族（`rho_map_set_c`/`get_c`/
  `has_c`/`remove_c`、`rho_set_add_c`/`has_c`/`remove_c`，以及宽值
  孪生）：表操作接收预算好的哈希与一个 eq 闭包（`T__key_eq` 之上的
  fn 引用 thunk），探针先比哈希、仅在哈希命中时才派发闭包——相等键
  给出相等哈希，碰撞仍按内容解决。端到端钉住：
  `tests/language/structural-keys.test.rho`（其 std/test 检查在元组、
  结构体与枚举键上运行插入/查找/删除/迭代、变异法则、`Bytes` 深拷贝
  与 value struct 表面）、`packages/compiler/test/structural-keys.test.ts`
  （带理由的法则矩阵、合成去重、`keys()` 拒绝，以及
  `__rho_live_objects()` 归零的运行时法则）、claimcheck 注册表的
  `keys/*` 探针，以及旧"仅原始类型"措辞携带的键法则钉子的更新
  （`spec/overview.md` 的集合一节拼写新法则；`docs/errors.md` 与
  `docs/status.md` 已重新生成）。
- **`std/lru` —— 有界缓存（todo 第 40 项的补齐）** ——
  `lru.newLru(cap, sample)` 与 `lru.newLfu(cap, sample)` 构建网络程序
  常用的两种缓存形态，二者共用一个 `Cache[V]` 结构与一个 impl：LRU
  逐出最近使用戳最小者，LFU 逐出 (命中数, 戳) 序偶最小者、平局由更旧
  的戳裁决。`get` 记录一次使用并取 `mut self`（接收者须 rooted 在
  `let mut` 绑定），`peek`/`has` 观察而不扰动策略，`put` 插入或替换、
  超出容量时每轮逐出一个条目——对内建 Map 的一次 O(n) 扫描，即无环
  形态，教科书式的链表 LRU 是引用环，rho 的确定性引用计数无法释放
  它——另有 `remove`/`clear`，而 `pairs` 以逐出顺序（牺牲者在前）
  回答全部条目，稳定排序落入新数组。cap >= 1 时新条目绝不会栽在
  自己的 put 上；`cap <= 0` 什么都不存且绝不陷阱。键为 `string`
  （网络缓存的形态——内建 Map 只哈希原始类型键），值类型借 sample
  见证者带入，即 deque 法则。该单元今天平铺在 `std/`（第 33 项的
  分层重组将把它移到 `std/data/lru`）；`std/tests/lru_api.rho` 逐行
  钉住十二条法则表（JS 侧钉在 `tools/std.test.mjs`），doc 栅栏由
  `tests/std-docs/services.test.rho` 钉住，claimcheck 注册表新增
  `lru/` 探针。
- **`std/log` —— 级别与可插拔 sink（todo 第 40 项的补齐）** ——
  五个级别按严重度排序（`Level.Trace`..`Level.Error`，经
  `levelRank`/`levelOf` 映射 0..4 秩，`levelName` 给小写名，
  `levelParse` 按 ASCII 大小写不敏感解析），`Logger` 是一道门加一个
  sink：`write` 只在门之上把 (秩, 消息) 交给 sink。默认 logger 携带
  以 Info 为门的 NO-OP sink——导入并写日志只花一次秩比较，不触碰
  宿主。`setSink` 可插入任意 rho 闭包（`(i32, string) -> unit`——
  收集器、过滤器、打印机），`setGate`/`gate` 移动并读取门，
  `atLevel` 为调用方自己的昂贵格式化设防（门省的是 sink 的 I/O，
  绝不是实参的代价——rho 没有惰性实参），`calls`/`gated`/
  `clearCounts` 分别清点门两侧的写入。`newHostLogger` 是宿主后端
  版：其 sink 调用 `rho_log.logWriteHost(rank, msg)`，且只在该闭包
  内被点名——所有 logger 都带 rho sink 的程序根本不携带 `rho_log`
  导入（io.overHost 的可达性法则），sink 的返回是 unit——日志是
  单向的。该单元今天平铺（第 33 项将把它移到 `std/dev/log`）；
  `std/tests/log_api.rho` 钉住 rho sink 法则表，`tools/std.test.mjs`
  以真实的 `rho_log` 组跑宿主 sink 一腿（行按秩先到，被拦截的写入
  绝不抵达，导入段双向钉住），claimcheck 注册表新增 `log/` 探针，
  运行器在 securerandom 之旁新增 `rho_log` 行收集器。
- **`std/xml` —— 宽大的 XML/HTML 词法分析器（todo 第 40 项的
  补齐）** —— rholex 恢复风格的平面字符扫描：它绝不陷阱、绝不停
  止，把任何输入变成带位置的 token 流，外加一列带位置的
  `Recovery {msg, pos}` 记录，点名输入错在哪里。`xml.overStr(s)`
  构建一个；`next(mut self)` 拉取 token——每次一个，`Tok.Eof` 一次，
  之后永远 `None`——每个变体的首个载荷都是 token 起点的字符下标
  （regex 法则）。八种：`Text`（原文——引用不解析，散文中的 `&`
  与不开启任何结构的 `<` 就是普通文本）、`Open`（名字、按文档顺序
  的 `Attr` 列表，含带引号/不带引号/无值三形态与自闭合位）、
  `Close`、`Comment`、`CData`、`Doctype`（认内部子集的方括号）、
  `Pi`、`Eof`。恢复法则：被输入截断的结构仍产出其 token，携带输入
  给出的一切，外加起点处的一条恢复——被截断的标签、注释、CDATA
  段、声明与 PI；未终止的属性值；重复属性（保留第一个，HTML 法
  则）；`</ name>` 中的空白；闭合标签的属性（解析后丢弃）；起了头
  却没有收尾的引用，以及 `&;`——而无法开启引用的 `&` 不产生任何
  恢复。没有递归，一万个嵌套标签与两个毫无分别。该单元今天平铺
  （第 33 项将把它移到 `std/data/xml`）；`std/tests/xml_api.rho` 钉住
  正常路径表，`std/tests/xml_hostile.rho` 在一份结构齐备的文档上
  逐位置扫描截断与破坏——`tools/std.test.mjs` 中独立的 JS oracle
  重算恢复计数——并逐字钉住全部十一条恢复消息，claimcheck 注册表
  新增 `xml/` 探针。
- **todo 50 的文档增补：迁移指南、由语法索引生成的速查表，以及两道
  新的实战菜谱** —— /docs/migration/ 收录三份来源指南（TypeScript、
  Rust、AssemblyScript），每份一张概念对照表（源概念、它的 rho 写法、
  一句话的差异）、双向的陷阱，以及一个移植示例——rho 那一半在浏览器
  里当场编译运行（前后的两节钉住每场移植都要回答的三个问题，以及为
  它收尾的 std/test 套件形状）；/docs/cheatsheet/ 是那一张单页卡片
  ——语法表在构建期从语法索引的清单生成，每个构造一行、按组排列
  （tools/syntax-inventory.mjs 现在是索引测试与站点构建共读的同一份
  清单，加入语言的构造不可能漏掉这一页），它的 Option/Result 方法表
  则从编译器自己的内建表生成——与 LSP 补全服务的同一个表面；实战菜
  谱新增两道：JSON 直接解码成结构体（`json.parseAs[T]` 与合成的
  `toJson()` 往返），以及画布帧的像素滤镜（RGBA8 上的 BT.601 亮度循
  环，字节之律全程在场）；文档枢纽、导航与区块的上一篇/下一篇翻页器
  如今数出九个页面（guide、migration、cookbook、faq、cheatsheet、
  spec、style、interop、examples——它们共享同一个阅读顺序）。每张新
  卡片都在快套件的 site-docs 腿里干净地编译运行，那条腿还对照两份清
  单钉住速查表的完备性，每条新字符串都在文案层里带着它的中文孪生。
- **`@play-rho/webpack-plugin` —— webpack 构建加入打包器故事** ——
  `packages/webpack-plugin` 下的 loader + plugin 组合：插件注入一条
  `module.rules` 规则（`enforce: "pre"`）并承载项目级选项；loader 在构建
  期用 @play-rho/compiler 编译每个 `.rho` 导入，供给与 register 和
  esbuild 插件相同的生成 ES 模块胶水（导入时实例化一次，每个 `pub fn`
  一个绑定，外加 `main`、`liveObjects` 与 `setWrite`，模块对象作为默认
  导出，wasm 以 base64 随源码同行）。源文件上方的 `rho.toml` 像塑造
  `rho build` 一样塑造构建（`[build]`、`[web]`、`[dependencies]`；没有
  清单时 `import "std/json";` 照常工作），`manifest` 选项可为走不上来的
  源文件钉住一份 `rho.toml`。vite 插件产出的同一批工件：模块 JS，以及
  每个源文件（和每个被导入单元——为它单独编译）旁边的 `.d.ts`，由
  `tsc --strict` 测试腿钉住。编译错误是携带编译器诊断（文件、行:列、
  源码片段）的 webpack 模块构建失败——绝不是裸崩溃。浏览器目标：未拼写
  `features` 时，项目的 browserslist（从 webpack context 向上找到）映射
  到特性门，并输出一条点出决定性查询的 INFO；`rhoWebpackPlugin({ features: ... })` 一并压过 browserslist 与清单；哪儿都没有意见时，
  清单自己的 `[build] features` 说了算（webpack 构建有清单通道，缺席的
  意见不得覆盖它）。胶水是带顶层数 await 的 ES 模块：构建需拼写
  `output.module` + `library.type: "module"` 与 `topLevelAwait` 实验选项。
  与之同来的还有：集成共享的 loader 面移入 `@play-rho/cli`——browserslist
  映射现在是 `@play-rho/cli/browserslist`（vite 插件以同名再导出；拒绝
  文本通过 `remedy` 选项点出调用方集成，默认不变）、
  `generateModuleDeclarations` 移入 `@play-rho/cli/embed` 与其他 loader
  机器为伴（vite 插件再导出一个把头部钉在自己名下的包装）、
  `rhoProjectOptionsForFile` 长出 `features` 与 `manifest` 覆盖（门在
  最后生效，如 CLI 旗标），`rhoModuleSurface` 的 externs 拒绝点出该
  loader 所属的集成。
- **语言服务器的重构动作：提取函数与提取变量、内联变量、整理导入
  （排序、删除未用的、经自动导入补齐缺失）、调用层级，以及
  `textDocument/implementation`** —— 重命名与引用早已建好的解析机器，
  如今回答这些它开启的日常编辑，每个动作的结果都由
  `packages/lsp/test/refactorings.test.ts` 交给真正的编译器检验。提取函数
  把一个块内的完整语句收进一个插入在 enclosing 之上的新 fn（其文档注释
  原位不动），参数是自由读取按首次使用排序——选择区写穿的名字拼成
  `mut x: T`，内建修改器（`xs.push(v)`）与调用 `mut` 形参的 fn 也算在内
  ——恰好一个逃逸的绑定作为新 fn 的结尾返回（绑定可变时调用处拼
  `let mut`），被覆盖的结尾表达式不带分号地流过调用点；拒绝理由读起来
  就是规则：跨越 match 臂或块边界的选择区、夹带的 `return`、目标循环在
  选择区之外的 `break`/`continue`、`self`、多个逃逸绑定、说不出类型的
  自由变量。提取变量取一个表达式——完整的选择区，或光标处的最内层
  覆盖（光标落在运算符上时即运算符连接的表达式）——变成插入在表达式
  语句之上、缩进与语句一致的 `let extracted`，名字编号越过 fn 或模块
  已绑定的任何名字；没有语句列表可以容纳新绑定之处（裸 match 臂体）
  拒绝，初始化器读到的名字在插入点不可见时也拒绝。内联变量把单次使用
  的绑定的那一处使用替换为其初始化器（非原子时加括号）并删除声明行，
  服从成文的纯度法则（打印内建、修改器、extern、`dyn` 派发、经 fn 值的
  调用、表里拿不到源码的函数体——各自拒绝；用户 fn 的函数体传递检查，
  深度有界、递归可容忍）与遮蔽法则（初始化器读到的每个名字在使用点必须
  解析到同一个绑定）。整理导入按模块路径排序导入块，删除精确的重复与
  未用的——绑定名没有任何标识符读取（词法流与 AST 的插值部分都算）的
  导入即未用，而解析什么都没产出的文件拒绝删除——并经自动导入搜索补上
  缺失的导入：未解析的模块形使用（`head.member` 而 head 什么都没绑定）
  与恰好一个同词干的同目录文件、该词干的内建 std 单元、或恰好一个按
  依赖路由的文件匹配，每行按构建路由的拼法书写；夹在导入之间的注释
  依旧拒绝排序。调用层级骑在
  `prepareCallHierarchy`/`incomingCalls`/`outgoingCalls` 上：项永远是声明
  （使用 site 准备它，就像重命名那样解析），incoming 调用把 rename 走的
  正向闭包与反向导入者（其调用点正向闭包永远看不到）折叠在一起（从
  使用 site 出发的准备可以抵达会话从未打开的声明文件，其磁盘分析按反向
  走查的候选检查一样记忆化），outgoing 调用经检查器自己的记录点名被调
  者，丢掉没有自己声明的那类（变体构造器、内建、经 fn 值的动态派发）。
  `textDocument/implementation` 回答 trait 声明、`dyn Trait` 类型位置或
  trait 类型绑定所点名的 impl 块，各自落在其所在文件的坐标里，覆盖被
  分析文档的整个导入闭包。能力通告在 `quickfix` 之外加上
  `implementationProvider`、`callHierarchyProvider` 与
  `refactor.inline`/`refactor.extract`/`source.organizeImports` 动作种类。
- **`std/linalg`** —— 一个新单元，收拢每个 WebGL/WebGPU 场景都要说的
  三维数学词汇，用 rho 写在一组泛型值结构体之上：精度在实例化处书写
  （渲染循环的顶点用 `Vec3[f32]`，其外的世界坐标用 `Vec3[f64]`），每个
  运算都单态化成直线式的 wasm 算术——值结构体就是一组局部变量，因此
  在扁平 `Array[f32]` 之上的十万顶点变换循环每帧零分配（由编译产物的
  IR 扫描与泄漏检查钉住，claimcheck 注册表中的
  `linalg/transform-loop-zeroalloc`）。表面：`Vec2/Vec3/Vec4` 带分量
  运算符与 dot/cross/length/normalize/lerp（`(1-t)` 形式——t = 0 与
  t = 1 按位精确回答）/distance/reflection；列主序 `Mat3/Mat4`
  （字段 `mRC` 按第 0 列在前的顺序声明，向量从矩阵右侧相乘，正是
  `uniformMatrix4fv` 无需重排直接读取的版式）；`Quat` 带哈密顿 `*`、
  按位精确的三明治 `rotate`，以及 `slerp`（经双覆盖翻转取最短路径，
  端点按位精确，f32 三角函数加宽到 f64 计算后一次性舍回）；构造器——
  平移、缩放、轴角与欧拉旋转、右手 `lookAt`（退化标架回答单位阵，
  绝不制造 NaN）、OpenGL 约定的 `perspective` 与 `ortho`；精确的伴随
  矩阵逆（`inverseOr`，回退值在调用处书写，零行列式不经阈值直接回答
  回退值），并以 `(m.inverseOr(z)) * m == identity` 在精确矩阵上按位
  钉住；带射线求交的包围盒与球（`Option[T]` 的 t 值，平板法与二次
  方程表全部钉住）；以及半浮点转换（`f32ToF16Bits` 就近偶舍入，含把
  65520 送往半精度无穷的 RNE 溢出法则；`f16BitsToF32` 是精确展开）。
  运算符特质钉死 `Self x Self -> Self`，因此 `*` 表示复合（`m1 * m2`、
  `q1 * q2`），改变形状的乘积写成具名方法（`m.mulVec4(v)`、
  `q.rotate(p)`）——单元头写明了这条法则。每个值结构体方法与构造器
  都文档化其存储法则，每个文档示例都能编译、运行，并在
  tests/std-docs/numeric.test.rho 里按字符精确钉住；驱动程序
  （std/tests/linalg.rho）对着独立的 JS 孪生逐行钉住（同一公式跑在
  Float32Array/Float64Array 数学上，运算精确处按位比较，rho 自带的
  sin/cos/tan/acos 核遇上宿主 libm 处给 4 ulp）。
- **json 树如今可以双向承载 rho 值：std/json 1.5 声明
  `ToJson`/`FromJson`，编译器按 Show 打印器的方式合成 impl** ——
  没有 derive，没有属性语法（第 32 条的答案，用于第 37 条）。两个
  trait 就住在 `Json` 类型旁边：`trait ToJson { fn toJson(self) -> Json; }`
  与 `trait FromJson`，后者唯一的方法是一个像 `From` 那样的转换函数——
  impl 头命名类型（`impl json.FromJson for P`），`fn fromJson(v: Json) ->
  Result[P, JErr]` 不收 `self`。一次 `.toJson()` 调用、一个限定名界限
  （`T: json.ToJson` / `T: json.FromJson`——类型参数界限现在可以解析
  带模块限定的 trait 名，沿用每个导入类型的法律）、一次 `dyn json.ToJson`
  转换、或新的读取入口 `json.parseAs[T](text)`——parse 加解码，一次
  调用——都会在程序第一次需要它时为具体类型就地合成编译器提供的 impl，
  每个类型一个函数，从不需要的类型分文不付。用户的 impl（两个 trait
  皆可）总是胜出。**形状是法律**：结构体的字段名就是按键序写出的键
  （合成出来的对象因此持有解析树自己的法律——有序 getter、按位的
  `equal`、规范化序列化），元组与 `Array` 是数组，`Option` 可空
  （`None` 是 null），`Result` 是 `{"ok": t}` 或 `{"err": e}`，`Bytes` 与
  `string` 是 JSON 字符串（Bytes 保持自己的原始字节，合法 UTF-8 是调用方
  的契约），i32/i64/byte 是精确数字，f32/f64 走数字法律，`char` 是单字符
  字符串，无载荷的枚举变体是其名字的字符串，带载荷的变体是
  `{"tag": Name, "values": [...]}`——载荷按声明顺序。读取是写入的逆：
  每个解码失败都是本单元点名出错成员的 `JErr`（`field 'x': expected a
  number`），每层一个路径步，`pos` 答复 -1（树不携带文档偏移；只有
  `parse` 自己的失败携带，并经 `parseAs` 原样穿过）；类型没有点名的成员
  被忽略；整数字段拒绝浮点拼法。树上无法承载的成员——`Map`/`Set`（表
  的成员顺序是它的历史，不是文档法律）、`weak`、函数值、定长数组——让
  类型没有 impl，并在调用点拒绝，点名障碍物与能手写这棵树的 impl。
  递归形状会终止（转换的签名先于其体检查注册，于是穿过 `Option` 的
  `Chain` 按名字解析自己的嵌套需求）。例 39 的管线变成了这次往返：
  CSV 表进来，规范化 JSON 数组出去，文档读回它来自的记录并做不动点
  校验——手写的 `Json.Obj` 成员消失了。由
  `tests/language/json-synthesis.test.rho`、编译器套件的
  `json-synthesis.test.ts` 与七个新的 `json/*` claimcheck 探针
  （docs/status.md 的 `## json` 节）钉住；spec/overview 的
  trait/模块节以双语陈述这条法律。


- **`std/decimal`** —— 新单元，面向金额的定点小数：一个 `value struct`，
  由符号、0..=18 的标度与五个 30 位肢体组成，强制无标度量级不超过
  i128（±2^127 − 1——正好让两个满标度的金额相乘而不丢一位；零永不为
  负，这是每个运算都回答的规范形式）。溢出法则一条：完全且饱和，写在
  头注里并在边界钉住——每个运算先以不限位数的数字精度算出精确结果；
  类型装不下的数位（低于分辨率的，或保留它们会超出 39 位有效数字的）
  向零截断，小数数位先付（值保住高位数字——1e38 − 1e-18 落成标度 0
  的 38 个 9），连标度 0 都装不下的量级则饱和到表示边界（即边界值
  本身）；除零同样饱和（a/0 落在符号边界，0/0 回答所求标度上的 +0）
  ——绝不陷阱、绝不回绕、任何算术调用都不会失败。表面：
  `fromI64` 与 `fromI64Scaled`（分的构造器）、带标度合成的
  `add`/`sub`/`mul`（mul 落在标度之和、封顶 18）、接受
  `Round.HalfAway`（平局远离零）或 `Round.Banker`（平局取偶）的
  `div` 与 `quantize`、向零的 `trunc` 与 `round`、带值相等性的
  `compare`（`impl Eq` 对齐标度，`0.1 + 0.2 == 0.3` 照字面成立；
  `impl Add`/`Sub`/`Mul`/`Cmp` 让金额读作数学）、`fromString`——严格的
  金额文法，答成 `(Dec, Option[DecErr])` 对，拒绝带原因与出错字节
  （点号前后都须有数字；越界与小数过多的拒绝落在引发它的那个数位
  上）——保留标度结尾零、绝不出指数的 `toDecimalString`（往返是
  不动点）、`fmtParts`（符号、按 `,` 分组的整数部分、小数数位——调用
  方经 fmt 的 spec 拼装货币行的件），以及委托给 std/fmt 现已发布的
  精确转换的 `toF64`（`decimalToF64`，浮点格式化器自己运行的那条
  正确舍入的十进制 → 双精度路径；std/fmt 升至 1.5.0，纯增量）。算术
  跑在朴素的十进制数字数组上，肢体代码只剩两个转换助手；value
  struct 不曾上堆，故无从泄漏。驱动 std/tests/decimal.rho 钉住 539 行
  ——金额法则、i64 角点上的构造器、两种模式的平局、每一条解析拒绝、
  饱和角点，以及 40 例的种子网格——由 tools/std.test.mjs 里的 JS
  BigInt 孪生逐行重算（溢出法则的付零与饱和路径都在内）；claimcheck
  注册表新增 `decimal/` 探针，docs/status.md 新增 `## decimal` 一节。
- **`std/unicode`** —— 新单元，承载 Unicode 文本形式与度量，用 rho 架在
  真实的 UCD 数据之上（快照 18.0.0，由 tools/unicode-tables.mjs 生成；
  生成器先让派生表对着宿主自己的 Unicode 实现自检——对 `String.normalize`
  做穷举单码点扫描与一千二百万对的起始符加重音符号网格，对
  `Intl.Segmenter` 跑六万个随机串——表才落进单元）。`nfc`/`nfd` 是规范
  组合与分解形式（UAX #15）：完整分解表配稳定的规范排序，组合对表按
  排除集与非起始符分解的规则剔除后构建，Hangul 音节走算法法则（11172
  个音节没有一行表）；兼容形式（NFKC/NFKD）0.1.x 不做。
  `graphemes`/`graphemeStarts`/`graphemeCount` 切出 UAX #29 的扩展字素簇，
  规则全家桶齐全（GB3 的 CR x LF、GB4/5 的控制符断点、Hangul 音节规则、
  GB9/9a/9b 的标记尾巴、GB9c 的 InCB 连接规则、GB11 的 emoji ZWJ 序列、
  GB12/13 的区域指示符成对法则）。`isWideChar` 与 `columnWidth` 回答
  东亚宽度列——每个 W/F 字符两格——这是刻意最小化的度量，调用方的
  断行度量器与等宽列数学都架在它上面。单元只 import std/text（UTF-8
  编码器的家），再无其它；方向是算过价的——单元的字符串字面量模块级
  全量驻留，std/text 绝不能骑在本单元约 100 KB 的导入边上，CJK 文字
  判定继续以 std/text 为家。驱动 std/tests/unicode.rho 对着宿主神谕
  （String.normalize、Intl.Segmenter、入库的 EAW 抽取）钉住 69 行，
  一条 claimcheck 探针无泄漏地钉住法则，文档示例在 tests/std-docs 有
  逐字符的钉子。
- **内联枚举——双布局法则** —— 所有载荷都是非堆类型（标量、值结构体、元组、定长数组、
  其他内联枚举；`V128` 除外）、且最宽变体的展平载荷放得下一个标签词加两个载荷词的枚举
  以内联方式表示：值是一组普通 wasm 局部变量（成员 0 是变体序号标签，载荷词按对齐规则
  跟随），按值复制，永不分配，永不计入引用计数——回答 `Option[i32]` 的 `find` 在
  100 000 次调用中零分配（验收钉：IR 扫描与存活对象均为平）。任何位置的一个堆载荷——
  一个 `string`、一个 `Bytes`、一个堆结构体——让整个枚举保持在装箱布局上，与内联前
  编译器发射的字节逐字节相同（一个完全装箱的程序其模块跨此落地钉为逐字节相同）。缘由：
  `Option[i32]` 形状的答案——一次查找、一次解析、一次 find——为两个词的值每次调用付
  一个盒子加 RC 流量；内联布局让缺席情形像值结构体让组免费一样免费。接纳位置：局部
  变量、参数与返回值（多值 ABI 以其标签加载荷词承载内联枚举，因此
  `Map[K, Option[i32]]` 的查找经由新的 `rho_map_get_o` 运行时风味读作一次平坦调用，
  零分配），以及堆结构体字段（枚举的成员在字段偏移处嵌入；字段读或写携带的 RC 流量
  与标量字段恰好一样——没有；这正是 `std/deque` 曾用来存它的环的形状）。载荷槽位与
  变体无关，而每个槽位声明的词是任何变体放在该位置的最宽成员，因此 `Yes(i64)` 旁边
  一个 `No(对组)` 保持 i64 逐位精确，而更窄变体的词在复制位点重解释（浮点对位重解释；
  整数对回绕与零扩展——对词本身都保位）。`match`、`if let`/`while let`、`?`、方法
  表面（`isSome`/`isOk`/`unwrap`/`unwrapOr`/`map`/`mapErr`——Result 在两种布局上都
  保持无 `unwrap` 法则）与 `Show` 打印器在两种布局上行为一致。拒绝，每处以指明性
  **E0223** 诊断（错误页获得该族）指名载体与装箱替代：`Array`/`Map`/`Set` 元素与键
  ——消息拼出 `Array[BoxedOpt]` 配 `struct BoxedOpt { v: ... }` 的替代——以及闭包
  捕获（env 存引用大小的槽位）；`pub fn` 导出 / `extern` 边界同样拒绝内联枚举（宿主
  ABI 携带单值与堆指针），这把互操作演示的缺席单元移到了 `Option[string]`——堆载荷
  让它保持装箱，跨界一个指针，JS 故事不变。装箱法则的语料迁移，各自带版本号提升、
  每个钉不变：**std/deque 1.2.0**（环槽位是 `Slot[T]` 包装单元——数组拒绝裸枚举
  元素）与 **std/regex 1.1.0**（编译出的程序骑一行一字段的 `Cell` 单元，且逐指令的
  发射拼写移入小标量参数辅助函数，使 100 深嵌套的编译保住其栈预算）。钉：编译器
  套件的 `inline-enums.test.ts`（零分配 find、双布局方法/match、装箱字节相同与行为、
  值结构体载荷往返、无 RC 字段、拒绝、宽度法则、多值调用），十一个 claimcheck
  `enum/` 探针（docs/status.md 的 `## enum` 一节），以及 spec/overview.md 的
  "内联枚举：双布局法则"一节（中英双语）。

- **值结构体与固定数组可以返回——多值 wasm ABI** ——
  `fn add(a: Vec2, b: Vec2) -> Vec2` 可以编译了。旧的单结果 ABI 是值
  路径留下的唯一一堵墙：E0214 拒绝一切以 `value struct` 或 `[T; N]`
  为结果的函数、方法与闭包（"返回会把值直接重新装箱回堆"），于是
  向量数学要么分配要么借道出参数，`impl Add for Vec2` 一直无法书写。
  wasm 多值结果清单（2021 年起是每个引擎的基线）改为直接承载组而不
  装箱：组结果摊平为每个标量成员一个 wasm 结果
  （`flattenWasmResults`，与参数 ABI 的摊平精确互为镜像）——被调方的
  `return` 从前到后压入各成员（成员 0 落在操作数栈的栈底），调用方把
  应答收进目标组的连续局部变量、自栈顶向下弹出，因此收集顺序由两端
  共同读取的同一个成员清单钉住。RC 法则是值路径自己的那条：组是非
  装箱的局部变量，所以返回路径以零次 RC 操作移动它——调用两侧没有
  dup、没有 drop、没有分配（编译器套件的 IR 扫描把工作负载钉在零
  `dup`/`drop`/`dupReg` 指令、零分配形状上，`vsret/return-zero-rc-law`
  探针经真实流水线持有该法则）。打开的位置：函数、方法（含堆结构体
  上返回值结构体的 `mut self` 方法）与闭包（提升体的 `call_indirect`
  类型携带摊平后的结果；检查器的 fn 类型法则随之打开）、固定数组
  `[T; N]`，以及面向值结构体的运算符 trait——`impl Add/Sub/Mul/... for
  Vec2` 可以编译，`a + b` 降级为 impl 的重整方法调用，其 `Self` 返回
  是一次普通的组返回。不动的位置：宿主边界保持拒绝（收发值结构体的
  `pub fn` 导出仍是 E0214，带指明宿主 ABI 的消息，extern 同），切片
  保持 E0216 的返回拒绝——切片返回是第 11 项的第二阶段，是生命期
  法则而非 ABI 法则。堆路径按构造即未被触碰，且已钉住：经同一 ABI
  返回的堆结构体保有其单结果签名（类型节中的 `(i32) -> (i32)`）、
  其 `return` 的一次 `local.get`、其调用点的两字节 `call; local.set`
  收集——编译器套件的白盒 `vsret-abi` 钉对两种形状都解码类型节与
  调用/返回字节流。注册表的 E0214 行移除返回载体；其余每个载体的
  措辞不变。
- **`rho build --report[=file]` 与 `rho run --report` —— 构建报告与运行
  报告** —— "我的模块为什么慢、为什么大"从此有了面向用户的答案。
  `rho build --report` 在构建之后测量已产出的模块：代码节里每个函数体
  的字节量、按节序排列（保留的用户函数是 `fn` 行，按需纳入的运行时
  助手是 `rt` 行，`_start` 包装器最后），每个用户函数带着 tree-shaking
  保留它的理由链——`main (program entry) -> checksum (called by
  main)`；pub 导出以 `(export)` 为根，提升的闭包以 `(closure in ...)`
  为边——外加被 tree-shake 掉的名字、字符串池的字面量数与字节、导入
  列表，以及多文件构建的逐单元拆分（每个源文件自己的函数体与字节，按
  各声明的复合源偏移解析）。字节量就是代码节自身的条目大小，因此各
  条目加一个计数前缀恰好等于节 payload、首行总量等于节的编码大小——
  编译器以对模块的独立解码钉死这些和，mandel 内核的报告是验收腿。
  `--report=<file>` 把文本写入文件（`-` 与裸旗标表示 stdout）；
  `--compare <prev>` 读取上一次的报告并打印逐函数差量——变化、新增、
  消失，总量在首行。报告只做测量：带报告的构建产出的字节与不带完全
  一致，`--lib` 拒绝这对旗标。`rho run --report` 以开启运行时插桩的
  方式重新编译——静态数据与 bump 堆之间划出每函数三个 i32 字的计数
  区（分配、dup、drop），每个站点一条平衡递增——运行结束后把退出时
  的活跃对象数和每个计数器动过的函数一行的 `counters <fn> <allocs>
  <dups> <drops>` 打到 stderr：分配归因于其代码造成它的函数（对象
  构造与对会分配的运行时助手的调用；被调方的流量留在被调方的行），
  内联元素访问站点的 dup/drop 包括在内，运行时自身助手的工作不予
  归因。验收运行以零活跃对象收场且指名分配站点；陷入 trap 的运行在
  任何报告之前结束；`--report` 在已编译模块旁与 `--wasmtime` 旁都被
  拒绝（计数表只有进程内引擎读得到）。编译器侧：`EmitOptions.onReport`
  以 `EmitReport` 对象收到整份报告，`EmitOptions.counters` 开启插桩
  ——宿主可以直接消费报告对象。
- **从 Node 运行 `.rho`，以及其余打包器** —— 此前唯一的构建集成是 vite
  插件；Node 项目只能先跑 `rho build --web` 再手动导入产物，Rollup、
  webpack 与 esbuild 用户则一无所有。工作区加入两个新包，共同骑在
  一个共享的加载器表面上（`@play-rho/cli/embed`：`.rho` 文件所在处的
  项目上下文——`rho.toml` 查找、`[build]` 发射选项、`[dependencies]`
  依赖图、`[web]` 胶水配置——加上作为一条拒绝消息的编译诊断，以及把
  `rho build --web` 胶水嵌入单个 ES 模块的嵌入器）。**`@play-rho/register`**：
  `node --import @play-rho/register app.mjs` 通过 Node 的同步模块钩子
  （`module.registerHooks`；走加载线程的 `register()` 拼写在当前 Node
  已被弃用）解析每个 `.rho` 导入——文件在导入时编译，wasm 实例化一次
  （顶层 await），导入应答每个 `pub fn` 一个函数，外加 `main`、
  `liveObjects` 和 `setWrite`，整个模块对象作为默认导出；包装脚本里的
  `rhoRegister({ externs })` 为 `extern` 声明绑定宿主模块，编译失败则
  以编译器自己的诊断拒绝导入（文件、行:列、源码片段——错误码
  `RHO_COMPILE_ERROR`，不带任何引擎崩溃的栈帧）。esbuild 插件
  （`@play-rho/esbuild-plugin`）在构建时编译同一导入并生成同样的胶水
  ——`externs`/`stdRoot`/`simd` 选项、wasm 以 base64 内联、`.rho` 编译
  错误作为携带诊断的 esbuild 构建失败——其 README 附带一个可用的
  Rollup 封装（一个 `load` 钩子捕获插件自己的 esbuild 处理器），并由
  该包的套件对着真实的 `rollup()` 构建运行。register 套件在临时目录里
  按npm 安装的布局链接包，端到端运行文档中的命令：导入、清单与
  std 导入流程、externs 成对绑定、损坏文件的拒绝（消息里是诊断，
  报告里没有任何栈帧）。互通页新增「Node，无需打包器」一节，其三张
  卡片由 site-docs 套件钉在文档命令的真实运行上。`@play-rho/webpack-plugin`
  在同一表面上补齐了整套故事（见上方独立条目）。
- **调试构建维护影子调用栈——一次陷阱会打印出带位置的 rho 调用栈** ——
  `debug = true` 的第三件插装（与 `debug_assert`、溢出检查并列）：每个
  调用点在其被调方拥有 rho 帧时压入一个条目——调用方函数的池内名字与
  调用点的复合源偏移——到一棵线性内存的影子栈上（状态单元住在陷阱
  记录的保留窗口里，条目按倍增增长从 bump 顶预留，即 drop 栈的预留
  法则），每条返回路径弹出最内条目。陷阱展开时不运行任何返回路径，
  因此飞行中的帧在宿主读取内存之前都在——按构造与引擎无关，与陷阱
  记录同一法则——`rho run` 在陷阱自身那一行之下打印它们：
  `at sum (list.rho:5:5) ← main (list.rho:10:3)`，最内层在前；整棵栈的
  最内一行就是陷阱行本身；失控递归的渲染封顶在最内 20 帧加
  `... N more`。`main` 与每个 `pub fn` 导出重置条目计数的方式与重置
  g_stack 相同，因此陷阱后的重入从零开始；经过导出函数的调用链在该
  边界重新开始记录——正是预算自己的重启法则；弹出带守卫，重启绝不
  会把计数推成负数。两个特性相互组合：栈预算把 12 个影子字节随帧
  一起计费（`frameBytes`），预算容纳的深度恰好配有影子栈所需的内存。
  发布构建什么都不压、不含辅助函数、不携带名字池，并与未插装的形状
  逐字节相同（对照改动前的编译器验证过一次，并以 debug=false 即默认
  构建的逐字节相等钉住）。编译器暴露 `readTraceStack`（帧最内在前，
  名字已解码）与 `formatTraceLine`（拼接并封顶的 `at ...` 行）；
  `run()` 在 `error` 旁边合成 `trace` 字段；playground 的
  `executeProgram` 把同一批单元解码为渲染文本的第二行和一个结构化的
  `stackTrace` 数组。测试：编译器套件钉住帧遍历（深链与浅链、经数组
  派发闭包的间接调用）、干净运行的零、重入与导出边界的重置、
  预算组合的深度法则、发布的字节法则；`tools/debug-backtrace.test.mjs`
  钉住 `run()` 的精确 `error` + `trace` 行（含封顶）；CLI 套件钉住
  `rho run` 的 stderr（调试与发布）以及 wasmtime 腿的引擎无关性；
  新的 claimcheck 探针（`trap/trace-list-overflow-debug`、
  `trap/trace-caller-chain-debug`、`trap/trace-reentry-fresh-debug`）
  经真实管线钉住影子栈、调用方链与重入法则。

- **泄漏报告与结构体引用循环 lint——循环决策的工具一半** ——引用计数无法
  释放循环，而退出时检查只是一个数字，泄漏没有形状。现在有了：在开启分配
  日志的构建下（`[build] alloc-log = true`，或隐含它的 `debug = true`），
  每次堆分配都在一张以块地址为键的侧表里记录 `(类型标签, 分配点偏移)`，
  丢弃遍历会移除条目，所以这张表恰好装着 `__rho_live_objects()` 所数的
  对象——没有它的构建与普通形状逐字节相同。`rho run --leak-report`（对自己
  编译的运行同时把日志打开）在 `main` 返回后走这张表，把直方图打到 stderr，
  每个泄漏的类型一行——`2 × Node (allocated at main.rho:6, main.rho:7)`——
  分配点按陷阱记录位置的同一套办法对照复合源解析；干净结束的运行什么都不打，
  运行时辅助函数内的分配报告为 `runtime helpers`，没有日志的预构建模块报告
  存活数并指出构建开关，`--wasmtime` 拒绝二者并用（它读不到这张表）。lint
  在声明处抓住形状：W0207 构建结构体字段类型图（结构体声明了另一个堆结构体
  类型的字段即有一条边），大小大于 1 且每条边都是强引用的强连通分量警告一次，
  指明回边和打破它的 `weak[T]` 拼写——弱回边、枚举负载脊柱（`List` 枚举
  自引用）、结构体自引用（W0206 管写点自存储）、集合、元组、定长数组与泛型
  实例化都保持安静。编译器套件端到端钉住这张表（泄漏的循环说出类型标签与
  分配偏移、干净运行以零存活条目结束、rehash 增长保持计数、关闭构建逐字节
  相同）、lint 的触发与安静案例，CLI 套件钉住报告的确切行；语言参考（中英）
  新增泄漏报告一节，错误页记载 W0207，claimcheck 探针经真实管线以无泄漏
  守住整条法则。
- **`std/random` 长出 `Rng` 对象——纯函数旁边的有状态表面** ——
  `random.new(seed)` 构造一个，`impl Rng` 的方法在 mut-self 法则（接收者
  必须扎根于一个 `let mut` 绑定）下就地推进那四个状态字：
  `r.nextInt(lo, hi)`、`r.nextF64()`、`r.nextGauss()`，`r.save()` 交出
  `Xo` 快照，`random.restore(snap)` 把它接回。为何而作：本单元按设计就是
  状态传递（「不存在全局状态」），过去每次抽取得走两行状态穿线——
  `let p = random.nextIntIn(x, lo, hi); x = p.0;`——忘掉后半句就无声地
  重复同一次抽取，一个这个拼写自己招来的真实 bug 类（该设计早于
  `mut self`）。每个方法都是同一套算术的包装，构造上零漂移：同一种子下
  对象与纯函数的流逐次一致（STREAM-IDENTICAL），纯函数留给重放与无状态
  的调用者。`shuffle` 保持自由函数拼写——方法带不了自己的类型参数——
  经对象驱动：`random.shuffle(r.save(), xs)` 与
  `r = random.restore(s.state)`。标准库套件的新驱动把每个方法的等价性
  数到零失配（750 次 `nextInt` 网格抽取，倒置区间在内；一千次
  `nextF64`、一千次 `nextGauss`），并逐字钉住 `save` 对照纯状态、
  restore 重放与经对象的 shuffle 拼写；编译器套件对着随库发布的单元钉住
  `let`（非 `mut`）`Rng` 在首个可变调用处的拒绝（E0218）；数值类
  std-docs 套件钉住新文档示例的精确行；新 claimcheck 探针
  （`random/rng-object-equivalence`）经真实管线以无泄漏守住整条等价
  法则。单元升到 1.2.0；既有钉子一概不变。
- **Bytes 字面量 `b"\xFF\x00"` —— 原始内容字节，绝不是文本** —— 正是
  上面的 `\x` 限制为其腾出空间的那个字面量：`b` 必须紧贴引号
  （`b"x"`；带空格的 `b "x"` 仍是标识符旁边一个字符串），转义集是字节
  风味的子集——`\xNN` 可取任意字节值 00–FF（正是这个拼写证明该字面量
  存在的必要），以及 `\\`、`\"`、`\n`、`\t`、`\r`、`\0`——而
  `\u`/`${...}` 在此毫无意义：字节不是文本，所以 Bytes 字面量既不携带
  插值也不携带 Unicode 转义，未知转义会被拒绝（E0005）。该字面量就是
  一个 `Bytes`：`b"\xFF".get(0)` 是 `255`，`len()`、索引、`==`、迭代、
  变异与 `Bytes` 键都像对待任何其他 `Bytes` 值一样对待它。每次出现都是
  全新对象——`Bytes` 可变且引用计数，因此不同于字符串字面量，它绝
  不可能共享一份不朽的池副本——`b""` 是空 `Bytes`。
- **导入别名，按文件的模块命名空间** —— `import "std/json" as j;` 在本
  文件内为模块命名：长词干只在导入处拼写一次，两个依赖也可以都携带一个
  `vec.rho`（以两个别名并排导入）。模块名现在按文件存放：项目级词干
  唯一性法则废除，同一个文件里两次导入落到同一个名字上是一条错误，指名
  两行与 `as` 修法。别名是一个标识符——不是关键字、不是保留名
  （`Option`/`Result`）、不与本文件顶层项相撞——并完全取代词干，因此
  词干不是可用标识符的文件也能以可用的名字被导入。普通形式不变：不带
  `as` 时词干就是模块名，每个既有导入照旧编译。格式化器原样印回别名；
  `rho doc` 以词干为模块标题；LSP 经别名把 go-to-definition 解析到目标
  文件、把别名重命名限定在文件内（`as` 记号与该文件内的每一处使用），
  auto-import 快速修复继续生成普通形式。由编译器多文件套件、一个跑两个
  同词干单元的 `tests/language` 套件、两个 claimcheck 探针
  （`alias/two-same-stem-run`、`alias/collision-reject`）与 LSP 别名
  测试钉住。

- **调试构建在整数溢出处陷阱** —— `debug = true`（已保留 `debug_assert`
  的那个开关）背后的第二件插装：源码级的每个 `+`、`-`、`*`（`i32`/`i64`）
  在回绕结果之上运行一个按运算符定制的溢出检查，并以带位置的记录陷阱：
  `integer overflow at <文件>:<行>:<列>`——与除法故障同一形状（新的陷阱
  类别 9；操作数的低 32 位记入记录的操作数字）。方案在每个边界都精确：
  add/sub 用变号测试（`((a^r) & (b^r)) < 0`——五条指令，除陷阱外无分支）；
  i32 mul 宽化到 i64，把高位与纯符号扩展比对（一次 i64 乘法，无除法）；
  i64 mul 用受保护的除法探测（除数被挡在 wasm 的两个陷阱角落之外——零
  与 `MIN / -1`——探测本身不可能故障）。发布构建保持 wasm 的回绕契约：
  检查以 lowered 只在调试构建里写入的 span 戳记为键，因此未改动的源码其
  发布模块与未插装形状逐字节相同，增长的只有调试模块；编译器自己引入的
  算术（循环步进、地址寄存器）从不带戳记，在任何构建里都不检查。
  `std/checked` 迁移到无陷阱的内部实现——i32 形式宽化计算，i64 checked
  形式委托给内建方法，i64 wrapping 形式从 32 位车道重组回绕值——其驱动
  在两种构建下都与先前行为逐位一致地钉住。裸运算符的回绕值在
  `tests/language/int-wrap.test.rho`（发布）钉住，双构建法则在
  `tools/debug-overflow.test.mjs` 钉住，kind-9 记录在编译器的 traps 套件
  钉住，claimcheck 注册表新增调试陷阱与发布回绕探针。spec 总览新增
  「调试构建」一节（中英双语）。
- **`Array.new(count, fill)` 与 tabulate 形式——填充家族** —— 十个零
  组成的数组从前要付出一个循环的代价，如今有了日常构造器：
  `Array.new(count, fill)` 是长度为 `count` 的数组，每个槽位都持有同一个
  只求值一次的值，因此 `fill` 的类型必须是值语义或不可变的——标量、
  `byte`、`char`、`bool`、`string`、元组与枚举（`Array.new(n,
  Option.None)` 完全合法：各槽位共享同一个对象，而这些类型没有谁能被
  就地修改）。可变引用类型——结构体、`Array`、`Map`、`Set`、`Bytes`、
  `dyn`——会被拒绝，并点名修复写法：`'Point' is a mutable reference
  type: every slot would alias one object; build the elements with
  Array.new(n, fn(i) => …)`。这个 tabulate 形式就是第二个重载：
  `Array.new(count, fn(i) => …)` 对 `0..count` 中每个索引调用一次闭包
  （轻量闭包从期望的数组推断 `i: i32` 与 `T`；也接受带类型的闭包或
  一等函数值），因此每个槽位都是崭新的对象。`Bytes.new(count, fill)`
  是同一条法则作用在字节上，一次批量填充覆盖确切的分配。这里的 count
  是长度，不是单实参形式的容量提示：负数 count 会以新的 kind-10 记录
  陷入陷阱（携带程序算出的 count 与调用点作为报告位置），而
  `Array.new(n)` / `Bytes.new(n)` 保持其收敛；`count == 0` 为空；填充
  形式就是一次分配——没有逐元素 push（`rho_array_fill_val*` 运行时
  家族，批量填充助手的逐槽存储孪生）。固定数组重复字面量 `[v; N]`
  （`[0.0; 16]` 即 `[f64; 16]`）在同一共享规则下入列：一个值，`N` 份
  复制，引用类型的 `v` 以同样点名构造器的诊断拒绝。`Type.new` 补全表
  与签名帮助携带双实参形式（第一参数在单实参形式里名为 `capacity`，
  在双实参形式里名为 `count`），`array/new-fill-law`、
  `array/new-tabulate-distinct`、`array/new-fill-struct-reject`、
  `array/new-negative-count-record`、`bytes/new-fill-law`、
  `bytes/new-negative-count-record`、`fixarr/repeat-literal` 与
  `array/new-fill-count-zero-and-clamp` 探针，连同新的
  `tests/language/array-new.test.rho` 套件，一起钉住这个家族。
- **析构钩子：`impl Drop for S { fn drop(mut self) { ... } }`** ——
  结构体可以在自己的释放时刻运行代码：钩子体在值的强引用计数到达零的
  那一刻运行——在堆字段被处置、内存块回到空闲链表之前——因此函数体
  读到的自身字段仍持有原值，可以打印、调用其方法、记录到别处。`Drop`
  是编译器提供的 trait（用户重新声明 `trait Drop` 会被拒绝，与 `From`
  同法），它唯一的需求方法拼作 `mut self`——接收者是 mut-self 借用视
  图，与一切变更方法同一约定；这也正是 `dyn Drop` 没有 trait 对象形态
  的原因（dyn vtable 按值转发负载），而 `[T: Drop]` 约束能指名该 impl
  却无法派发钩子。钩子经由既有的迭代式处置行走触发——行走按类型标签
  分派，在 struct 分支的字段处置之前调用钩子——所以深达 20,000 层的
  `Drop` 结构体链仍保持常数 wasm 调用深度（探针以每个钩子都递增的共享
  账本钉住），钩子自身释放对象而重入行走也安全：待处置块的强计数读作
  死亡标记（-1 而非 0）直到其处置完成，行走中途的 `rho_weak_drop` 因此
  绝不能回收行走（或钩子自己的分配）仍可能触碰的内存块。作用域结束时
  钩子按声明的逆序触发；经由 `?` 早退与 `break`，退出帧持有的一切都在
  出口路上释放。头部位法则（新 E0221，注册表行同批落位）拒绝一切没有
  死亡时刻可钩的载体：值结构体不可 `Drop`（从不上堆）、枚举、原始类型
  与切片不可、泛型类型的参数形态不可（每个实例各自书写
  `impl Drop for S[i32]`）；块内恰好一个方法、拼作 `fn drop(mut self)`
  且无返回值，一个结构体一个钩子。显式的 `t.drop()` 调用是普通 mut 调
  用——只运行函数体、不释放任何东西；对象死亡时钩子照样触发。循环永远
  不会析构，泄漏报告现在把这一点说出来：类型带钩子的滞留行会标记
  `[Drop]`（`2 × Node [Drop] (allocated at main.rho:6, main.rho:7)`）。
  开销法则沿用 alloc-log 的先例：无 Drop 程序的 release 构建与钩子前
  形态逐字节相同（sha256 对四个程序钉住，取自 master f501a32c）。测试：
  编译器 `drop.test.ts`（释放法则、各项拒绝、弱暂存块的回收、字节
  钉）、语法索引中的 `tests/syntax/drop.rho`、十二个 `drop/*`
  claimcheck 探针、CLI 泄漏报告套件的 `[Drop]` 用例；spec 概览携带
  drop 钩子一节（英中双生），诊断普查守住 E0221 的行。

- **`std/iter` 1.5：惰性视图长出生产器 —— `enumerate`、`chunks`、
  `windows`、`chain`，以及自由函数 `lazyZip` / `lazyFlatten`** ——
  与融合循环终端并列的出口成形终端：同一趟对视图字段的融合行走，答案在
  出口成形。`enumerate()` 把幸存者与它们的幸存者下标配对——与 take 上界
  共用同一个计数器，绝不是原始槽位——`chunks(n)` 把幸存者切成连续的段，
  尾段装余量（非正 `n` 不回答任何段，从不出陷阱），`windows(n)` 恰好
  回答 `survivors − n + 1` 个重叠窗口，链上产出不足 `n` 个时什么都不
  回答（绝不给出短窗），`chain(more)` 在幸存者之后追加第二个数组，
  take 上界只约束幸存者一侧。缘由：视图原本只有 `map` / `filter` /
  `take`，每一条对过滤管线的带下标、分组或追加的读取都要先物化幸存者
  ——一次调用方并不想要的 `collect()`。生产器是终端而非包装，其形状
  正是惰性视图块注释记录的同一批编译器墙逼出来的：zip 与 enumerate
  需要把幸存者下标带进产出的值里，chunks/windows 需要跨幸存者的分组
  状态，两者都无法骑在逐元素闭包上——而一个给自己计数的闭包会在第一次
  消费时回答、第二次消费时说谎（视图是值；无状态的行走可以重复回答，
  驱动用同一视图消费两次钉住这一点）。跨类型拼写与 `lazyMap` 并列，
  理由同它的条款（泛型 impl 的方法不能自带类型参数）：`lazyZip(v, ys)`
  把第 k 个幸存者与 `ys[k]` 配对并在较短一侧停止，`lazyFlatten(v)` 按
  片序回答各片的元素，`take` 约束的是片。分配法则依旧——产物自己的
  数组是唯一的堆流量，管线从不物化——每个答案都与急切孪生
  （`arrays.zip`/`concat`/`flatten`、先过滤后循环）并排钉在驱动里，
  chunks/windows 由 `tools/std.test.mjs` 的 JS 切片谕示重算；新文档示例
  随 collections std-docs 套件落地，claimcheck 探针
  （`std-law/iter-lazy-producers-leakfree`）把整条法则经真实管线
  免泄漏地钉住。单元升到 1.5.0；既有钉全部不变。
- **`std/text` 1.9：字面量接缝的受限形式，加一个度量** ——
  `replaceFirst(s, from, to)`（`replaceAll` 的单次拼接孪生：第一处出现
  拼接后扫描即止——含 `from` 的 `to` 不再引发后续变化；未命中回答
  `s`，空 `from` 从不拼接，与 replaceAll 同法）、`splitN(s, sep, n)`
  （至多 n 段的切分：前 `n - 1` 个分隔符按 `split` 的法则切开——空段
  在内——余量整段作为最后一片；预算封顶的是切数而非段的内容——正是
  过去反复后处理 split 输出以接回尾部的 CSV 与参数解析形状；非正 `n`
  不回答段，`n == 1` 回答 `[s]`，空分隔符沿用 split 的单段法则）、
  `splitOnce(s, sep)`（第一次切分回答为一对 `Option`——首次出现处回答
  `Some((before, after))`，未命中 `None`，空分隔符依 `indexOf` 的空针
  法则在位置 0 切开，而 split 的单段答案是"处处匹配的分隔符"的段数
  法则）、以及 `editDistance(a, b)`（单位代价法则下的 Levenshtein：
  一次插入、删除或替换各记 1——没有加权表，换位也不是一次操作，
  "ab" -> "ba" 记 2；那是 Damerau 的扩展，不在范围内）。代价法则：
  对字符的两行动态规划（模块的下标法则），较短串骑在列上后每行为
  `min(na, nb) + 1` 宽——无论输入多长，每次调用只分配两个 i32 数组，
  对参数对称，空侧回答另一侧的字符数，永不入陷阱的法则照旧。缘由：
  补缺清点——`replaceAll` 已有，首个命中与限量形式没有，而模糊匹配的
  调用方一直在手写这个距离度量。驱动钉住每条已记档的边界
  （`tools/std.test.mjs` 用独立的 JS 参考实现重算每一行 editDistance，
  并另加 154 对种子的网格），新文档示例随 text std-docs 套件落地，
  claimcheck 探针（`std-law/text-literal-seam-leakfree`）把整条接缝
  经真实管线免泄漏地钉住。单元升到 1.9.0；既有钉全部不变。
- **`std/io` 与 `std/codec` —— 字节游标对象与线格式工具箱
  （todo 38）** —— 树里每个解码器都在手写 `bytesio` 调用并自备位置
  变量；协议工作（串口/USB、容器格式）需要一个"结尾是 `Option`"的
  读取器，以及路线图第 8 阶段假设的 varint、带标签字段与校验和成帧。
  `std/io` 给出：读取目标为 `Bytes`、`Array[byte]` 或宿主流的
  `Reader`——`read(n)` 回答 `Result[Option[Bytes], IoErr]`（干净结尾
  时 `Ok(None)`，否则恰好 `n` 字节；源先结束时在请求位置回答定位过的
  `Truncated`，失败的调用不消费任何字节），各定宽读取
  `readByte`/`readI8`/`readU16LE`……`readI64BE` 原地复刻 bytesio 的
  宽度，`readUntil` 读到分隔字节为止，`readAll` 排干，`skip`/`seek`
  带边界与定位；`Writer` 骑在可增长的 `Bytes` 上，承载 bytesio 的
  全部端序写入（`writeU8`……`writeI64BE`、`writeBytes`、
  `writeStr`）。宿主流走 `rho_stream` extern 命名空间——但拉取
  函数是存在读取器**内部**的函数值，只在 `overHost` 的闭包里被
  点名，因此读取目标全为缓冲源的程序不携带任何宿主导入；绑定宿主
  时，短分块由读取器重组并保留（std 套件对着分块的 JS 宿主驱动了
  这条法则）。游标对象是 `mut self`（接收者扎根于 `let mut` 绑定；
  拷贝是同一游标的另一视图），错误法则遵循风格指南：一个带定位
  变体的 `IoErr` 枚举（`Truncated`/`OutOfRange`/`NegativeLength`），
  `errMsg`/`errPos` 读取器，永不陷阱。`std/codec` 建于其上：无符号与
  带符号的 LEB128 varint（编码器恒规范；解码器在 i64 的十字节预算内
  宽容，更宽的编码或越过数值/符号位的比特以定位过的 `Overlong`
  拒绝），带标签字段的键形状 `(field id << 3) | wire type`，字段号
  1..=0x1FFFFFFF、线类型 0/1/2/5（组被拒绝；未知字段可跳过——前向
  兼容法则；敌意长度在拉取任何字节之前先对着读取器的剩余量封顶），
  0x00 分隔符上的 COBS 字节填充（每 254 字节至多一字开销、无转义，
  帧恰好就是 `readUntil(0)` 交出的序列），以及 std/hash 上的 CRC-32
  校验和成帧（校验和对原始载荷计算，先验证后作答）。每次解码都骑
  `From[io.IoErr]` 桥，报告失败**元素**的起点；编码器与解码器是
  `Encoder`/`Decoder` 的 `mut self` 方法（自由函数的参数拼不出
  `mut`），成帧半区是对整缓冲区的全函数。验收：一帧录制的串口帧
  ——固定的 36 字节序列、按 UART 链路原样携带、由
  `tools/std.test.mjs` 里的 JS 神谕独立重建——经两个单元解码，
  不含任何下标算术（`std/tests/serial_frame.rho`）；录制帧在**每一个**
  字节位置截断、外加每个单字节损坏，都以定位过的拒绝作答，绝不
  陷阱（`std/tests/codec_hostile.rho`）。各驱动的法则表在
  `tools/std.test.mjs` 里对独立 JS 神谕（DataView、BigInt LEB128、
  JS 版 COBS 与 CRC-32）逐字符钉死；claimcheck 注册表新增
  `std-law/io-unit-surface`、`std-law/codec-wire-laws` 与
  `std-law/io-codec-serial-frame`（状态页已再生成）；文档栅栏的输出
  在 codecs std-docs 套件中钉死；两个单元以 1.0.0 发布并带版本
  审计行。
- **`std/crypto` —— SHA-256、SHA-512、它们的 HMAC 与常数时间比较，纯 rho 写成** ——
  凡触及令牌、签名或密钥派生的 web 用途一直缺的那对摘要（`std/random` 的头注
  自诞生起就写明"非密码学"；如今密码学的那一半在它旁边落了地，且如实标明）。
  两个哈希都是逐位符合 FIPS 180-4 的规范实现，`Bytes` 与 UTF-8 字符串两个入口
  （`sha256`、`sha256Str`、`sha512`、`sha512Str`）；HMAC 恰是 RFC 2104——超过
  分块（SHA-256 为 64 字节、SHA-512 为 128 字节）的密钥先散列，补零密钥块对内
  层 XOR ipad、外层 XOR opad（`hmacSha256`、`hmacSha256Str`、`hmacSha512`、
  `hmacSha512Str`）；`ctEqual` 把每一对字节的 XOR 折进一个累加器，任何不匹配
  都不会短路遍历——长度是公开信息，长度不等时直接回答 false。诚实的法则写在
  模块头注里：纯 rho 意味着非常数内存、在常数比较之外不抗侧信道——哈希的运行
  时长只是消息长度的函数，密钥材料与普通值一样走普通内存、由普通收集器回收；
  威胁模型若要擦除缓冲或缓存硬化，需要的是宿主的密码学库。证明就是已发布的
  向量，逐位钉死：std 套件新驱动携带两个哈希的 FIPS 180-4 全套（空消息、"abc"、
  448 位消息、两块链、一百万个 'a' 的长输入）与两种宽度的 RFC 4231 HMAC 测试
  用例 1..7，64/128 字节块边界四周的 74 个长度逐行交由 node:crypto——独立的
  JS 参照——重算并逐一相符；三个 claimcheck 探针（`crypto/sha2-fips-vectors`、
  `crypto/hmac-rfc4231`、`crypto/ct-compare-laws`）经真实管线复核同一批值；
  新的 std-docs 套件钉住文档示例的逐字符输出。K 表与 CRC 表一样由整数运算现算
  （未调用的 import 只花 344 字节；一调用即拖入整个表面），每个旋转都按规范
  自己的圈数走单指令 `rotr` 内建；单元以 1.0.0 落地。
- **`std/securerandom` —— 经一个 extern 读取宿主的安全字节源** ——
  `secureBytes(n)`，即 `std/random` 明言拒绝伪造的能力：单元声明
  `rho_securerandom` 的 extern，只裹一条法则——`n <= 0` 不经宿主调用、直接
  钳制为空 Bytes（`arrays.repeat` 声明的钳制法则）。它记录的两个宿主是浏览器的
  `crypto.getRandomValues`（Web Cryptography API）与 Node 的 `crypto.randomBytes`；
  其它宿主自绑自己的组——`rho run --extern rho_securerandom=<shim.mjs>`，或
  携带 `{ rho_securerandom: ... }` 的导入对象（raw 形式绑定 wasm 字段，拼法为
  `securerandom.secureBytesHost`；宿主加载器在缺 plain 名时都会剥去 `file.`
  限定）。拒绝法则：`rho run` 默认不绑 securerandom 组，没有该能力的宿主会在
  实例化时失败，缺失导入的错误点名 `rho_securerandom`——绝不静默降级成弱流、
  绝不回零、绝不退化为伪随机；只导入而不取数的模块则完全不携带该导入（死
  extern 树摇法则，实测未调用的 import 为 0 字节）。std 套件的新测试在计数组
  之下跑驱动——钳制从宿主一侧自证（零与负请求从未到达宿主）、长度精确穿透、
  两次 32 字节取数不同、八次 16 字节取数两两互异——并钉住拒绝行为：无组的
  裸实例化抛错点名命名空间、工具链的 `run` 点名精确的组对、取数存活时导入节
  恰好携带那一个带限定的组对。两个 claimcheck 探针（确定性取数表下的
  `securerandom/uncalled-extern-no-import` 与 `securerandom/host-bytes-through-abi`，
  加上钉住导入节与 raw Bytes 边界的 `securerandom/called-names-import`）经管线
  复核法则；单元以 1.0.0 落地。
- **默认参数值——尾随参数可以携带 `= expr`，调用可以省略实参**——
  `fn pad(s: string, width: i32 = 8)` 不再需要一个重载对，也不再需要为
  单旋钮场景搭一个带 `..base` 的 `Spec` 对象。默认值在每个省略实参的
  调用点就地求值（表达式被编译进每一个省略它的调用，与手写实参完全
  一样——带默认的字符串字面量在每次省略调用时分配一个新对象，RC
  法则就是手写实参的那条），不存在隐藏的 thunk。默认必须是常量
  表达式——字面量、`const` 项或枚举构造器（E0200）——并对照参数
  类型做类型检查；在泛型函数上，类型检查按调用点对照实例化后的
  签名进行，提及类型参数的默认被拒绝。默认是尾随的（解析器拒绝
  出现在带默认参数之后的必填参数），永不落在 `self` 上，也绝不参与
  重载决议：重载成员不能携带默认，trait 要求、trait impl 方法与
  `extern` 同样不能（E0200）；闭包连拼法都没有。在导出的 `pub fn`
  上，折叠后的默认值骑在 `rho_abi` 节上（ABI v3 -> v4：每个导出参数
  一个 has-default 字节加其值），生成的 `.d.ts` 在 raw 与 glue 两种
  风格里都把参数拼成可选（`width?: number`），glue 的包装器用同一个
  常量填充被省略的 JS 实参（导出的默认必须能折叠为标量或字符串——
  枚举构造器默认在非导出函数上依然合法，E0201）。签名帮助点名带
  默认的参数并显示其值（`fn pad(s: string, width: i32 = 8) -> string`）；
  悬停与 `rho doc` 按所写声明镜像。std 收拢了它的第一批旋钮位：
  `hex.digitChar(d, upper = false)`、
  `hex.encodeI32(v, digits = 8, upper = false)`、
  `hex.encodeI64(v, digits = 16, upper = false)`，以及
  `test.approxF64(a, b, maxUlps = 4, absTol = 0.0)` /
  `test.approx(s, label, want, got, maxUlps = 4, absTol = 0.0)`——
  原来拼写 `false`/`8`/`16`/`4, 0.0` 的调用点省略它们。

- **指南开讲现代表面：工作中的切片、惰性视图与经 `dyn` 的派发** ——
  教学页新增三张可运行卡片，每张都与那里的所有卡片一样，由浏览器自测
  编译并运行。`window-stats.rho` 剪出 `84-load-report.rho` 确立典范的
  窗口统计形状：数据表上一道根视图，借用的 `Slice[f64]` 均值，每个
  窗口都是那道根视图的再切片（空区间合法，平局保持首窗），从不构建
  任何窗口数组。`lazy-census.rho` 跑 `83-word-census.rho` 所教的普查
  形状：一个急切的词元数组，其后每个问题都是一道惰性视图——
  `lazyMap` 的跨类型投影、`filter().count()`、`first()` 在命中处短路、
  `take(2).join(" ")` 钉住幸存者——每个终端一趟融合循环，任何地方都
  不存在中间数组。`dyn-shapes.rho` 把三个 impl 装进一个
  `Array[dyn Area]` 之后让循环经 vtable 派发，没有 `match`——何时该选
  `dyn` 的法则就写在旁边的段落里。集合与 trait 两节配上对应的段落
  （中英双语，与每节相同的键法则），指南自己的钉如实移动：页上
  43 张卡片、43 个 playground 链接、433 个去重后的深链载荷。
- **`bytesio.repeat(value, count)` —— n 个同一取值字节的构建器** ——
  线格式反复手写的平面填充：一个全新的 `Bytes`，每个字节都持有
  `value` 的低 8 位（`value & 0xFF`，与写入器同一掩码法则——
  `writeU8(buf, v)` 就是 `repeat(v, 1)` 的单字节孪生），`count` 为零
  或负数时回答空缓冲（`arrays.repeat` 声明的钳制法则，
  `Bytes.new(count)` 的容量下限照常生效）。促成它的清点在
  `42-video-motion.rho`、`63-video-write.rho` 和 video 单元自己的驱动
  里数到了同一个 `fn fill(n, value) -> Bytes` push 循环——三者构建的
  都是 Y4M 的色度平面——如今每个现场都是一次调用。单元升到 1.4.0，
  模块头的 append-only 段落点名了这个新起点，bytesio 驱动钉住填充、
  掩码（261 落成 5，-1 落成 255）与两个钳制分支。
- **`hex.encodeI32` / `hex.encodeI64` —— 一个整数的无符号位型转十六
  进制** —— 半字节循环反复重造的单字拼写：`v` 的无符号位型转十六
  进制，最高半字节在前，左侧补零到至少 `digits` 位（下限而非上限——
  正是 `text.padStart` 的法则；答案永不为空，零编码为 "0"），大小写
  由 `upper` 选择，与本单元其余编码器一致。促成它的清点数到了
  `70-text-encodings.rho`（UTF-16 单元四位数、码点最窄宽度）、
  `73-bytesio-format.rho`（单字节两位数）、两个示例的测试钉，以及在
  同一套算术上拼出的定宽摘要对 `std/hash.u32Hex`/`u64Hex`——一个
  函数如今全部覆盖，使之成立的是无符号位型法则：负 i32 是它的补码位
  （`encodeI32(0 - 1, 8, false)` 是 "ffffffff"），与 `bits.u32Decimal`
  以十进制打印的是同一个视图，64 位孪生回答摘要宽度
  （`encodeI64(0 - 1i64, 16, false)` 是 "ffffffffffffffff"）。单元升到
  1.2.0；codec 驱动钉住单字拼写、两个下限分支、各种请求下的零、
  `INT_MIN` 与 `i64.MIN` 的无符号视图，以及同一字的大小写。
- **`omap.omapGetOr(m, k, fallback)` —— omap* 语感下的内建 Map
  `getOr`** —— `k` 处的值，无等价键时回答 `fallback`，一次调用承载
  计数读取反复逐行拼写的 `omapGet(m, k).unwrapOr(fb)` 法则（排行榜的
  累计分就是那个形态）。与单元其余部分同一等价法则——恰当下界槽位
  上的键既不小于 `k` 也不大于 `k` 时存在，以 `less` 为准，从不查
  `==`，O(log n)——fallback 是普通实参，总是求值，命中时弃用（rho
  没有惰性实参；文档如实说明）。单元升到 1.2.0，延续其头部自 1.1 起
  记录的对齐计划；omap 驱动钉住计数循环、每个命中分支，以及未命中与
  空映射的回退。
- **`json.getOr` / `json.atOr` —— 树上的回退读取** —— 内建 Map 的
  `getOr` 法则搬到 JSON：`getOr(doc, key, fallback)` 回答 `key` 下的
  值（字符串键，`get` 自己的查找与重复键法则），`atOr(arr, i,
  fallback)` 回答 `i` 处的元素（`at` 自己的边界法则），未命中时回答
  调用者的值——`getOr(doc, "absent", json.Json.Null)` 把一次路径
  读取变成一个值，其后的每个形态问题都以 None 作答，现场无需逐点
  match。促成它的清点数到了文档遍历反复手写的同一个 Option 舞步助手
  （`69-json.rho` 的 `value()` 与它的钉就是那个形态），与 `Map.getOr`
  在内建表上退休的逐行税是同一笔账。fallback 是普通实参——总是求
  值，命中时弃用。单元升到 1.3.0，头部沿革点名新拼写，json 驱动钉住
  命中、键、下标、形态不符与空缺的未命中、Null 替身与可用的 Str
  回退。
- **`typedImports` —— extern 宿主函数以自然的 JavaScript 值往来，全程不碰
  线性内存地址** —— JS 宿主路径的 extern 表面（`run(source,
  { typedImports })`，以及 `instantiateRho` 的同名选项）现在双向自动编组，
  宿主回调永远看不到堆指针：富 `string` 参数到手就是解码好的字符串（非
  致命 UTF-8 法则），`Bytes`/`Array[byte]` 参数到手是一份全新的
  `Uint8Array` 拷贝，宿主可以保留、可以改写（视图会随内存增长失效；拷贝
  不会），`bool` 两个方向都以 JS 布尔值跨越，其余标量按值直通（`i64` 为
  `bigint`，`char` 为码点），unit 结果忽略回调的返回值，而富结果可以是
  普通的 `string` 或 `Uint8Array`——包装器经模块自己的 `rho_abi_alloc`
  分配、填好载荷、把所有权指针交给模块——也可以是 `null`，它按 0 穿越，
  是调用点会陷入陷阱的边界分配失败报告。签名来自模块 `rho_abi` 段的导入
  表，表覆盖到的每个声明 extern 各得一个包装器（字段查找沿用
  `rho run --extern` 的法则：先查精确的 wasm 字段名，再查导入文件里的
  extern 去掉 `file.` 限定后的裸名），于是没有声明对应的表项会被忽略，
  而模块声明了、表却没覆盖的 extern 保持未绑定，得到点名式的缺失导入
  错误——这份配对清单现在会排除类型化表真正覆盖的配对，而不是把未覆盖
  命名空间里的每一对都列出来。富结果只要不是自然形态就是一个指名
  `module.field` 的 `TypeError`——边界 JavaScript 一侧的校验——而 null
  结果产生的 kind-6 陷阱在 `run` 的 `error` 里如今读作 `the extern host
  function returned no result (null) at line:col`，不再以引擎干巴巴的
  `unreachable` 露面。原始的 `imports` 选项原样保留，并作为逃生口写进
  文档（富参数到手是堆指针，富结果要自行分配和填充）；两个选项点名同一
  函数时，原始形式获胜。`packages/compiler/test/typed-externs.test.ts` 的
  16 个钉子驱动这层穿过真实管线（字符串双向、空串结果、保留并改写的
  拷贝、bool/bigint 标量、null 结果陷阱文本及其位置、原始形式获胜法则、
  限定名的裸名绑定，以及每个场景的泄漏计数）。配套的教学路径一并更新：
  编译器 README 把 `typedImports` 摆在原始 `imports`/`instantiateRho`
  逃生口旁边的头条位置，根 README 的 extern 法则在原始 shim 契约之前
  点名类型化形式，互通页的无打包器卡片如今用 `run` 直接跑源码、extern
  走类型化编组——旧文本既点名了 `.wasm` 路径，又把裸指针递给 `string`
  extern 的回调，那段示例只在伪代码里成立。
- **`Map.getOr(key, fallback)` —— 一次调用完成的带存在性检查的读取** ——
  手写惯用的 `m.get(k).unwrapOr(fb)` 形态（各展示程序逐行拼出的计数写法）
  现在是一个回答 `V` 的内建方法：`key` 存在时回答该值，不存在时回答
  `fallback`，接收者的值保持不变，与 `get` 一致。命名沿用 Option/Result
  的 `unwrapOr` 语感——`...Or` 后缀就是这门语言"或者用回退值"的法则——
  裸拼写 `map_get_or(m, k, fb)` 也能一并解析，接线走同一批表（
  `RHO_BUILTIN_FUNCTIONS`、`MAP_METHODS`），所以 `rho doc --builtins`、
  网站的 API 参考和编辑器天然都会显示它。fallback 是普通实参——总是求
  值，命中时也不例外（rho 没有惰性实参；文档如实说明）——lowering 组合
  两个已被验证的形态（map_get 的查找加 unwrapOr 的分支），rc-insert 的
  借用接收者改写与 RC 平衡原样适用。Set 一无所获：`has` 本就是它的存在
  性测试，集合也没有可被默认的值。钉住：`packages/compiler/test/
  map-get-or.test.ts` 的 14 个用例（命中/未命中、即时求值法则、每种槽
  位宽度、泛型用户结构体映射、裸拼写、内建优先于导入单元的同名函数、
  泄漏计数），`tools/claimcheck.mjs` 的三个探针，以及规范中的 Map 段落。
- **`run(source, { stdin })` —— 编译器的一次调用运行助手** —— JS API 的
  全托管路径：`@play-rho/compiler` 现在能用一次调用回答"编译这段源码并
  告诉我程序做了什么"——`await run(source)` 返回 `{ ok, exit, value,
  stdout, stderr, diagnostics, wasm, instance, error }`，全程不接触任何
  wasm 字节。宿主法则与 `rho run` 一致：WASI preview1 shim、由 `stdin`
  供给的 `readLine()` 输入（字符串或字节；不给时程序读到的是空输入，而
  不是实例化失败）、恰在模块声明时绑定的内建 `rho_clock` 时钟（
  `rhoClockGroupFor`）、由构建选项推导的 `rho.oom` 钩子（
  `build: { oom: "hook" }`），以及经 `imports` 绑定的 extern 声明——内建
  命名空间合并到调用者的组之下，点名 `rho_clock` 就整体替换默认时钟，与
  `rho run --extern` 完全一致。`exit` 是进程退出状态（`main()` 的返回截
  断到低字节，unit main 为 0），`value` 是未截断的返回值，`instance` 是
  活着的模块实例，供调用方继续调用它的导出。失败是结果，不是抛出：编译
  错误只以 `diagnostics` 返回，运行失败以一行 `error` 返回，携带
  `rho run` 打印的同一文本与 `line:col` 位置——缺 `main`、未覆盖的
  extern（点名所缺的各对，移植自 CLI 的同一条法则）、内存耗尽，以及每一
  类受检陷阱（越界访问、除法故障、深度溢出、携带消息的断言、携带载荷的
  `Result` main 的 Err）——当 `resolve` 使其成为多文件运行时，位置对照
  composite 源解析。`compile` 接受的一切都随同一次调用生效。教学路径
  同步重排：编译器 README 先跑一次调用的 `run` 片段，把"先编译再实例
  化"这对流程记为嵌入方的逃生舱；根 README 的 extern 法则在
  `instantiateRho` 旁边点名了 `run`。
  `packages/compiler/test/run.test.ts` 的二十二枚钉让助手跑过真实流水线：
  退出状态截断法则、按 fd 捕获的 stdout/stderr、stdin 分块供给、有无覆
  盖组两种时钟、oom 钩子、多文件运行，以及每一种失败形态。
- **`rho build --web` 的胶水自己读旁边的模块：`load()` 不再需要 wasm
  字节** —— 生成的 ES 模块胶水入口 `load(source, options?)` 现在接受不
  传字节的调用：胶水自己读取旁边的 `<out>.wasm`（Node fs 或 fetch，与
  `--lib` 构建的默认导出一直遵循的"同目录"法则相同），读取失败时说出对
  症的补救（"pass the module bytes as loadApp()'s first argument"）。落
  在第一个实参槽里的选项对象被识别为选项（`loadApp({ write })`，无需位
  置性的 null——字节仍是缓冲区来源时照常占住这个槽），声明也拼出同一法
  则：`loadApp(source?: BufferSource | AppLoadOptions | null, ...)`。对
  由宿主自行供给字节的内嵌胶水，要求字节的签名保持不变（
  `@play-rho/vite-plugin` 以自己的加载器重新发出同一文本——其锚点法则
  不受影响）。面向消费者的教学在原本"readFile 再传入"的地方一律改写字
  节自由调用：互通页的 `app.mjs` 卡片是 `await loadLibrary()`，文件里没
  有任何模块路径；页面导语先讲无字节法则（裸 `WebAssembly.instantiate`
  卡片保留为标注过的附录）；`js-caller` 演示的调用方与 README 直接裸调
  `loadApp()`；CLI 的 `--help` web-glue 段写明同目录读取。
  `packages/cli/test/web.test.mjs` 逐条钉住：裸调用经旁边模块作答、选项
  占首槽的调用、缺模块时点名补救的拒绝，以及新的声明文本。
- **`rho init` 的脚手架读起来就是这门语言自己的代码** —— 生成的 `src/main.rho` 以现在的写法
  打印：内建 `println` 配普通字符串（`println("hello, world")`），不再是插
  值问世之前的权宜之计（`let mut spec = fmt.spec(); spec.prec = 0;
  println(fmt.str("hello, world", spec))`），其正文注释教的是 Spec 默认精
  度对普通字符串的截断——字符串插值早已解决的老问题。导入教学保留为头部注
  释（std 是内建依赖、其条目以限定名使用、相对导入按本文件所在目录解析）；
  程序的可观察行为不变（`rho run` 打印 `hello, world`，冒烟测试开箱即绿），
  脚手架模块卸掉了不再需要的 fmt 展平（wasm 从约 9 KB 降到约 2.5 KB），
  并以一枚新钉立下"首跑即净"法则：全新脚手架的 check、build、run、test 全
  部以空 stderr 通过——任何严重度的警告都为零——且 `rho run` 精确打印钉住
  的行。
- **链式再切片与 `rho watch` 的监视集：两处行为修正** —— 链式再切片（
  `xs[0..4][0..2]`）如今与两步拼写回答同一条幸存法则（条件赋值的链式形
  式曾在双臂上被 E0216 拒绝，而语义相同的两步孪生照常编译：再切片经
  `SliceExpr` 源继承所有者作用域，与一直以来的标识符一致；字段路径链的
  拒绝保持不变——那是冻结的诚实生命，已加钉防止磨损）；`rho watch` 在
  以错误收场的编译后把被删文件保留在监视集里，于是重建文件会触发重编译
  ，而不是让监视器沉默到下一次无关保存（干净编译的导入闭包仍整体替换集
  合）。新表面周边的三十三枚边缘钉描述这两处修正与邻域（三跳字段路径视
  图、内部 0x80 的 Bytes 并列、watch 的坏清单恢复与零防抖、惰性视图的
  map-后-filter 原值法则、LSP 修复钩子的不触发情形，以及构建与测试现在
  共用的基准校验器）。
- **语言服务器的跨文件接缝：声明单元的其余导入方、按名检索 std 表面、工具链
  std 对重命名只读** —— references 与 rename 的反向行走改以"声明单元"为钥，
  而非打开的文档：在 main.rho 的使用点上重命名 `lib.helper`，现在连
  main.rho 的兄弟导入方（同样导入 lib.rho 的 other.rho）一起改（旧实现会漏
  掉它们、留下编译不过的工程）；导入方候选来自三个有界、按路径去重的集合
  ——声明文件所在目录及其项目树、会话中打开的文档（无工作区根时，依赖单元
  的用户侧导入方只有这里可知）、以及每个打开文档自己的目录与项目树（打开
  项目里的磁盘导入方）——每个候选仍须通过最终裁决（其项目检查必须真正加载
  声明文件），并预先过滤到真实的导入行（`import "std/text"` 命中，文档注释
  的提及或 `mytext.rho` 永不命中），与正向检查同一份备忘缓存。std 单元双向
  参与：从主文件对 `text.toUpper` 的 references 抵达 std 源文件里的声明与
  项目里的其余导入方；从打开的 std 单元声明的 references 抵达会话中的导入
  方。重命名永不修改工具链自带的 std：宿主注册的依赖根（内建 std）中的声明
  拒绝弹出重命名框并以拒绝信息点名出路，而 vendored std
  （`[dependencies] std = …`）是项目自己的文件，照常重命名——两处重命名证
  明都用真实编译器复查重命名后的工程，落地的重命名必是编译通过的重命名。
  `workspace/symbol` 获得依赖单元的 pub 表面（内建 std 为首）：任何尚未被
  导入的单元里的函数都可按模糊名检索，单元 stem 作容器名，与已加载单元、
  项目磁盘索引各列一次不重不漏——每个依赖根一次 readdir 树，每个单元文件走
  mtime 键控的解析缓存，重复查询只余 O(文件数) 次 stat，无任何重新分析。
  `packages/lsp/test/cross-unit-navigation.test.ts` 钉死全部行为（兄弟导入
  方的 references 与 rename 附编译证明、std 双向 references、std 重命名拒绝
  与 vendored 放行、未导入单元的可检索 pub 函数、已加载单元只列一次、私有
  助手不出现）。
- **`rho watch`：开发循环——编辑 → `rho run` 的内环自动闭合** ——
  `rho watch <file.rho>|<dir>` 按 `rho run` 同一条"源码或项目"法则解析目标，先构建一次
  并报告（`ok` 附构建毫秒数与警告数，或第一条诊断自己的 `file:line:col` 一行），然后监
  视该次构建真正加载的文件——编译器交还的导入闭包（`project.modules`），加上治理构建的
  每个 `rho.toml`（根清单与各依赖项目自己的；工具链内建 std 与它不进 `rho package` 归档
  一样不进监视集）——绝不目录一把抓。每次保存重新编译并只报一行；`--run` 在每次干净构建
  后重新执行程序（以脱离的子进程运行 `rho run`：stdout 与 stderr 实时流出，非零退出各占
  一行），下一次保存先杀死上一轮的整个进程组——先 SIGTERM、宽限后 SIGKILL——再启动替
  身，长跑程序永远堵不住循环，两轮运行的输出也永不交错。监视器架在覆盖文件集的最小目
  录集合的 `fs.watch` 上并按集合过滤（构建从不加载的陌生 `.rho` 不触发任何重建）；事件
  在 50 ms 去抖窗内合并（`RHO_WATCH_DEBOUNCE_MS` 可覆盖），文件 mtime 与大小仍与上次构
  建一致的到达只是该次保存的余波而非新改动——编辑器的全量保存风暴就是一次构建。编译失
  败是一行，不是退出：watch 留在原地等修复。Ctrl-C（或 SIGTERM）关掉监视器、杀掉在跑的
  子进程、打印一行总结 —— `watched 12 files, 34 builds, 2 errors` —— 并以 0 退出；非零
  退出只有启动期拒绝（输入不存在、目录及其上层都没有 `rho.toml`、给 watch 点名了编译好
  的模块——请用 `rho run`）与无法观察的监视器。`packages/cli/test/watch.test.mjs` 端到
  端钉死：闭包文件的保存与陌生文件的沉默、保存风暴合并为一次重建、`--run` 的流式输出、
  进程组斩杀不留幸存者，以及各退出码。
- **`Bytes` 获得全序** —— `<`、`<=`、`>` 与 `>=` 按无符号字节对两个缓冲做
  字典序比较：第一个不同的字节分出先后，前缀并列时更短的缓冲排在前（标
  准的字节串序——`==` 按字节比较的内容法则扩展成全序，于是排序键、二进
  制格式字段与以字节为键的表都走运算符排序，不再手写循环）。与它镜像的
  相等同一位置法则：是内建，绝非用户 `impl Cmp` 表面——一次借用式运行时
  比较（`rho_bytes_cmp_borrow`，哈希表相等助手的排序孪生，经两个缓冲的间
  接数据指针读取）回答三路符号，每个运算符只读它与零的关系。混合类型操
  作数是指点明确的拒绝（`cannot compare values of type 'Bytes' and 'i32'
  with '<'`），聚合类型保持只等——`Array[T]` 与元组的排序照旧拒绝，原样
  不变。`std/json.bytesCompare` 保留签名、手写循环消亡：函数体现在从运
  算符读出，序列化器的规范键序逐字节不变（std 123/123；新表面逐一算子钉
  死：前缀并列、双空、0x80+ 字节、拒绝信息，以及 `sort.sortBy` 对
  `Array[Bytes]` 的端到端排序）。
- **std/iter 1.4：惰性视图——每个元素零分配的组合器** ——
  `iter.lazy(xs)` 把数组包进一个 `Lazy[T, U]` 结构，整条管线都在字段里
  （根数组、filter 与 map 两个阶段闭包、两个在位标志、`take` 的存活上
  限）；`.filter(p)` / `.map(g)` / `.take(n)` 以重建该结构的方式组合（每
  次包裹一次小分配，只有同类第二阶段组合时才分配一个闭包——绝不分配元素
  数组；第一个 filter 或 map 直接装下调用者的函数，因此深度为 1 的管线
  在熔合循环里发出的调用与手写循环完全一致）。终结端——`.count()`、
  `.sum()` / `.sumI64()` / `.sumF64()`（各函数体按元素类型单态化；元素不
  是对应数值类型时在调用点拒绝并点名该操作）、`.collect()`、
  `.forEach(f)`、`.first()`、`.join(sep)`——各自只跑一趟熔合循环，每元素
  零堆流量：过滤掉大部分输入的管线从不为被丢弃的元素付出物化代价，峰值
  页数停在根数组那一档。阶段法则与 eager 半边写在一处：`.filter` 永远测
  试原始元素（即使写在 map 之后——"测映射值"的读法留给 eager 孪生拼
  写）、`.map` 按书写顺序组合、`.take` 限定存活元素、视图持有根数组且从
  不改动它，驱动里每条答案都与 eager 孪生并列钉死。跨元素类型的投影是自
  由函数 `iter.lazyMap[T, U, V]`（泛型 impl 的方法无法自带类型参数——单
  元文档记录了这条语言边界与另外两条：不能部分实例化 impl，以及迫使"休
  眠恒等"设计的分支合流法则）。实测（lab/notes/std-iter-lazy.md，带吵闹
  机器警示）：100k i32 上 filter+map+sum——峰值页数与手写循环相同、管线
  零分配，墙钟落在手写循环与 eager 拼写之间；剩余差距被逐指令归因于一等
  函数值走间接调用（编译器去虚化杠杆，已记入路线图）。基准三件套与运行
  器在 `lab/iterlazy/`，记录在 `lab/results/lane-stditerlazy.json`。
- **编辑器答上解析器丢掉的那个点，无方法提示亲手执行自己的药方** —— 在实参
  列表内部敲下的点（编辑中的 `text.contains(s.trim()., "x")`）此前只能补全
  出通用关键字列表：解析器对点所在的语句恢复不出任何东西，也就没有可读接收
  者类型的字段访问。语言服务端现在对改写过的源码副本再检查一次——点号之后
  紧随一个占位成员名、已敲出的部分前缀被舍弃、点号及之前的每个跨度原样保留
  ——再检查沿用该文档自己的导入解析，接收者类型直接读自检查器自己的表；修
  复后的位置给出的答案与完好位置完全一致（接收者自身的方法面、排在其下的导
  入单元可调用函数、已敲前缀的过滤——泛型调用接收者也在内：实参列表里的
  `iter.map(xs, fn(t) => t.len()).` 会给出 Array[i32] 的方法，`iter.sum`
  以整调用形式在列）。方法糖拒绝也带来其提示所暗示的修复：提示点名恰好一个
  导入单元自由函数的 E0206 拒绝（`'text.split' is a free function of an
  imported unit; call it qualified with the receiver first: 'text.split(b,
  ...)'`）如今带上快速修复，把点调用改写成那个限定调用——接收者成为实参
  1，已写实参顺次跟随——而复数提示（多个单元都提供该名：属歧义，非机械选择）
  与改写无法原样搬移的接收者（调用结果、提示中的省略号拼法）依旧不给修复。
  应用后再检查，改写落在限定拼法自己有针对性的裁决上（真正的实参不匹配），
  取代无方法这堵墙——提示言明的法则，如今成为机械操作。
- **调用 rho 再也不必报出 `.wasm` 路径——源码与项目目录才是接口** ——
  每个感知清单的命令（`rho run`、`rho build`、`rho check`、`rho doc`、
  `rho test`、`rho package`）都能以项目目录（或 `rho.toml` 路径）代替工作
  目录：`rho run examples/app` 在被点名目录及其上层找到清单并作用于该项目，
  无需 `cd`；`rho test` 以该项目清单的 `[build]` 选项与 `[dependencies]`
  图编译被点名目录下的测试（直接点名的测试文件仍按单文件处理）；
  `rho package` 写明其可选的 `[<dir>]` 实参（此前解析器会静默吞掉它）。
  源码专属命令（`rho build`、`rho check`、`rho doc`、`rho fmt`）遇到编译
  好的模块时按指路的拒绝方式回应（`rho run app.wasm`），不再吐出一片二进
  制噪音的解析错误；被点名目录及其上层都没有清单时，拒绝信息点明目录与
  `rho init`。`rho run app.wasm` 的接受度原样保留。
- **每个标识符背后的可见性走查摆脱平方项** —— 分析过程为每个文档构建一次
  可见性区间索引（每个局部绑定记录其可见的字节区间，每个 AST 上下文位点
  记录产生它的区间，遮蔽法则编码为按最外层优先折叠的嵌套森林），标识符分
  类、悬停、跳转定义、补全与重命名都改为对这些区间二分查找回答，而不是每
  个位置都从模块根部走查 AST（138 KB 单巨型函数文件：语义 token
  235.3 → 5.2ms；140 KB 多声明文件 18.6 → 11.3ms）。精确性由对保留的参照
  走查的差分测试钉住：在一组带怪癖构造（遮蔽、`if let`/`while let`、match
  守卫、解构、`for` 可迭代对象、闭包、插值字符串、结构字面量 `..base`、
  延迟声明、损坏文档的错误恢复）的每个字节偏移上逐一比对。
- **std 的整数标量形状、ASCII 判定与 find/flatMap** —— 整数标量形状有了家（math 1.3：`abs`/`absI64`/
  `min`/`max`/`minI64`/`maxI64`/`clamp`/`clampI64`/`clampF64`——clamp 法则
  成文、`abs(MIN)` 回绕角落 pin、平局答第一参、NaN 与 −0.0 直通），text 1.8
  补齐 ASCII 判定三件套（`isAsciiUpper`/`isAsciiLower`/`isAsciiAlnum`，
  char 类型、下划线注明非成员），iter 1.3 增加短路 `find`（find/position
  一致性 pin）与 `flatMap`（一次走查，`f` 恰调 `len(xs)` 次）；各单元头部
  的方法缝合段落点名内建接收者表面到哪里结束、自由拼法从哪里开始
  （checked 的孪生已文档化，不升版）。
- **const 按用内联** —— 只写一次的 const 临时量的字节直接发射到它唯一读
  者的操作数位置，不再经 `local.set`/`local.get` 对往返——局部清理对折叠
  的无栈孪生：无窗口、无跨指令法则、任何东西都不跨控制流，读者可以隔任
  意远；luma 与 fir 的填充循环每迭代少发射 8 条指令（83 → 75、111 → 103），
  所有内核模块都瘦身（luma 4889 → 4800、fir 6029 → 5933 字节），校验和
  处处逐位一致；拒绝形状全部 pin（除法故障检查保住操作数、检查点、push
  分支、flag-1 set 索引、argConv 位置），`opt/const-use-fires` 加入
  claimcheck，探针的字节 pin 锁定 3996。
- **语言服务器补上日常驾驶的缺口** —— std 函数的悬停把单元的文档注释带
  到签名上方（普通函数路径曾只有裸签名）；点号补全列出首参能接收该接收
  者的导入单元 pub 函数——签名代入类型实参、片段直接插入带接收者预填的
  完整调用（`text.split(s, sep)`）——std 表面与方法 sugar 拼法一起可发
  现；导入文件的诊断按各自 URI 与坐标发布（问题面板把损坏文件列在它自
  己名下），并带所有权法则：打开的导入文件不被根文档的磁盘走查覆盖，导
  入被修、被删或根文档关闭时清除陈旧发布。逐次编辑的语义 token 刷新同
  时摆脱了平方级重扫——括号状态增量维护，区间经由一个二分查找的行首索
  引回答（140 KB 多声明文件：语义 token 73.6 → 46.7ms，文档符号
  344.7 → 0.5ms，折叠 602.7 → 0.3ms）。
- **方法调用 sugar 解析到导入的 std** —— 接收者自身表面（内建、impl、
  trait 方法、枚举词汇表）答不上的调用 `recv.name(args)` 解析到导入单元里
  首参能接收该接收者的同名自由函数：作用域里有 `import "std/text";` 时，
  `s.contains(needle)` 调用 `text.contains(s, needle)`；对 std/iter 的
  `xs.map(fn(x) => x * 2)` 像任何调用一样从接收者推断泛型实例。接收者自身
  的表面永远赢，根文件函数绝不入候选，重载集走既有机器逐调用点解析，两个
  单元都适配同名时是点名两处签名的 E0205 歧义。sugar 能直接接手的接收者
  ——绑定、字面量、字段/索引链、调用结果、集合字面量——直接解析；其余
  形状（包括切片视图的创建——重查会报视图自身的移动）与无人接收的名字
  保留 E0206 无方法错误，且当某个导入单元提供该名时，错误点名限定调用。
  同一贯穿让 Option/Result 接收者补上缺失的表面：内建枚举词汇表之外的名
  字（`isSome`、`unwrapOr`、`map`……）现在先走用户 impl 表面与 sugar，
  再落到普通错误——过去词汇表关口直接开火的地方，用户方法或导入单元的
  同名函数现在能解析。
- **std 的样板杀手落地** —— 十五个调用方一直手写重拼的增量式便利函数：
  text 1.7（`lastIndexOf`、`stripPrefix` / `stripSuffix`、
  `splitWhitespace`、`lines`、`eqIgnoreCase`），iter 1.2（i32/i64/f64 的
  `max`/`min` 族——`Option`，空集答 `None`，NaN 双向服从比较法），
  arrays 1.1（`zip` 截到短侧、`flatten` 一层），json 1.1（`get`/`member`
  直接收 string 键、字节转换在边界处做一次，`asText` 折叠 Str 解包与
  UTF-8 解码）。每个函数都带 why-文档与可编译示例。
- **`rho run` 接受编译好的模块** —— `rho run app.wasm`（包括演练场
  Download 按钮交出的那份文件）按字节原样运行：不再重编译，同一引擎、
  同一主机法，`rho.oom` 钩子按模块自己的 import 段声明绑定，`rho_abi` 段
  先行把关（版本不符引用失配信息，没有该段则按「不是 rho 模块」拒绝）；
  构建旗标在 `.wasm` 旁按名拒绝，`--wasmtime` 同样能跑预编译模块。
- **字符串增长填满自己的块** —— 超过 256 字节细段后，`+=` 与标量追加家族
  的持有者增长分支把请求容量向上取整到分配本来就会落进的类边界，64 KiB
  的 `+=` 增长串精确填满 128 KiB 块而不是跨进 256 KiB 块（增长探针实测
  13 → 7 峰值页）；细段保持原有的逐字节翻倍，ASCII 标志位与精确类复用
  法则不动。
- **bool 参数导出可从 playground 调用** —— 面板渲染了 checkbox 却把
  HTML 的 "on" 当值解析，每个 bool 实参调用都被拒绝；checkbox 状态现在
  喂给调用，切换时像输入一样冲掉过期结论。
- **枚举包装 16 字节** —— variant tag 打包进 type-tag 字（`typeId |
  variant<<16`），每个 `Option`/`Result` 风格的堆包装从 24 字节降到 16，
  载荷移到 +12（宽载荷保持 +16 的 8 对齐）；16 位 type-id 预算现在由超
  过 65536 时的响亮 throw 强制，生成的 web glue 在描述符里记录
  Option/Result 的槽位偏移而非重算——ABI 版本按偏移记录法则 2→3，过期
  的仓库外 glue 响亮拒绝而不是误读 tag。
- **无符号排序是内建了** —— 无符号视图的 `u`- 前缀家族补全：`i32` 与
  `i64` 上的 `ult`/`ule`/`ugt`/`uge` 经 wasm 无符号比较指令回答 bool（各
  一条指令，`lt_u`/`le_u`/`gt_u`/`ge_u`），`ucmp` 是 `Cmp` trait 符号约定
  下的三路 -1/0/1 形式（无分支的 `ugt - ult`，三条指令，无分支无陷阱）。
  两个操作数都按位模式读——`(0 - 1).ugt(0)` 为真而有符号 `<` 说 -1 < 0，
  `(i64 MIN).ucmp(i64 MAX)` 为 1——于是排序键、CRC 字、哈希字与长度字段
  的排序走这里，不再走 std/bits 的 XOR 偏置模拟，而模拟随它预期的内建
  一起消亡（`cmpU32`/`cmpU64` 已删；std/bits 1.2.0 保留打印位模式的无符
  号十进制拼法 `u32Decimal`/`u64Decimal`）。与每个 int 方法相同的位置法
  则：接收者的宽度为实参定型，跨宽度（即混合有符号/无符号）、bool、
  float 或 string 实参是指点明确的 E0200 统一拒绝，错元数是 E0206——
  不隐式加宽，无混合符号比较。常量折叠覆盖两种宽度的四个比较（折叠对
  指令逐位精确）。
- **工效修复落地** —— `Option[T].unwrap()` 成为陷阱式内建
  （Some 回答载荷，None 结束运行并留下指名操作的 kind-8 陷阱记录；仅方法
  形式，Result 保留 unwrapOr 词汇）；`?` 现在骑上返回 Option 的函数里的
  `Option[T]` —— Some 解包为 v，None 返回 None，不经 From，在返回 Result
  的函数里骑 Option（及反向）依旧拒绝，消息同时点名两种类型；忘写的 std
  或依赖导入终于直说 —— 不导入就写 `text.split(...)` 得到
  `unknown name 'text' — std/text exists but is not imported; add 'import
  "std/text";'`（修法本身是主消息；拼写错误保持朴素的 unknown 措辞，
  LSP/playground 的导入 quickfix 两种口音都收）；字符串 `<` 的拒绝消息指
  出路（`import "std/text"` 之下的 `text.compare(a, b)`）；
  `sort.byCmp(items, cmp)` 按 Cmp 符号法则排序（负 = a 在前，`impl
  Cmp`/Rust `sort_by` 法则），"b 减 a" 的手顺写出来就是想要的降序 ——
  std/sort 1.5.0，稳定性在符号形式下钉死。
- **Result main 失败时的错误载荷按值渲染，而不只是变体名** —— 失败行按
  `print` 渲染同一值的方式渲染载荷：可打印标量与字符串照旧，枚举错误类型
  走 Show 源码形状（`NotFound` 裸名、`NotFound(3)`、引号嵌套法则下的
  `NotFound("gone")`、多载荷变体、结构体载荷递归）——经错误类型自己的
  `impl Show`，否则用按需物化的编译器默认打印机；没有打印机可服务的枚举
  诚实回退到匹配到的变体名。退出码、单行 stderr 形状、`?` 位点与 kind-7
  记录契约不变。
- **LCG 填充重写的组克隆持有自己的临时变量；一个静默误编译死亡** ——
  填充循环的克隆构造修好（递推步进链不再逐元素重跑），luma 与 fir 的填充
  循环每组发射的指令少 60%；同一工作改为拒绝它曾误编译的形状——写在
  分组存储与循环计数更新之间的用户局部写入曾被静默丢掉（校验和错误而
  RC 校验器全绿），现在该形状被拒绝。
- **std 的有状态包装器长出 mut-self 方法，自由函数拼法退役** ——
  `impl Heap[T]` 与 `impl Deque[T]` 承载全部有状态表面——`h.push(j)`、
  `h.pop() -> Option[T]`、`d.pushFront/pushBack/popFront/popBack`——走在
  mut 位点法则之下（根上 `let mut`）；读者（`peek`、`len`、`isEmpty`、
  `front`、`back`、`capacity`、`toFrontArray`）取普通 `self`；pop 直接
  回答元素，排空写成 `while let Option.Some(v) = h.pop()`。一操作一个
  家：自由拼法删除而非转交（pqueue 1.1.0、deque 1.1.0），别名法则统一为
  mut 方法法则——改动经每一个别名可见，旧值版本制下"经一个绑定的 pop
  会静默清掉另一绑定的槽位"的皱褶不复存在。`Vec`/`Array` 内建方法保持
  自有 push/pop；omap 有意不动（其 insert/remove 返回新映射值——快照
  语义）。
- **网站的文档搬进同一个屋檐** —— /docs/ 成为 guide、spec、style、
  interop、examples 的枢纽（每个都带侧边栏目录、上一页/下一页、面包屑），
  旧路由以静态 meta-refresh 重定向页应答并带 canonical 链接，/spec/ 保留
  为 /docs/spec/ 的别名，构建期键检查会在任何英文字符串缺中文孪生时让
  构建失败。跳到正文是每一页的第一个 Tab 停靠点，所有运行输出
  aria-live=polite，playground 长出状态栏（位置、tab 宽度、编译器版本、
  上次运行耗时）。
- **有界的插值旋钮与空值守卫的边界读取** —— 插值格式规约的旋钮有界且诚实：width
  数字串超过 1024 或 precision 超过 27 在解析期以点名上界的 E0100 拒绝
  （两个错误输出就此终结）；类型化标量数组的边界 fuzz 真抓到
  一个 glue 破洞——缺失或 null 实参在 shape 检查之前就崩了 count 读取，
  glue 现在做 null 守卫；集合的 NaN/-0.0 法则钉死（contains(NaN) 为
  false、indexOf(NaN) 为 -1、对 contains/indexOf/== 而言 -0.0 就是 0.0）；
  Show 自引用环的陷阱钉死（到达上限的 call-depth 记录，stdout 无输出）；
  fuzz 语法长出七个浅家族（切片视图、用户 Show 打印、mut-self 方法、
  From/? 链、轻闭包、索引字段写、字段 punning）。
- **文档注释变得强大** —— 任何文档注释里指名真实条目的反引号片段都交叉
  链接到它的页面锚点（三种引用形状：`std/<unit>`、`unit.item`、裸的同
  单元名字），链接完整性测试对解析不了的片段构建即失败；`# Params` /
  `# Returns` / `# Errors` / `# Panics` 小节在条目上渲染为定义列表，在
  `rho doc` 与 LSP hover 里仍是可读的条目列表；搜索索引长出以名字与签名
  打头的逐条目条目（搜 "fixed" 直达 `std/fmt/#fn-fixed`）。四个单元迁入
  完整约定（omap、bitset、csv、ini）。
- **npm 打包落地：`@play-rho/std` 与 rho.toml 里的 npm 依赖** ——
  `packages/std` 以 `std/<unit>.rho` 路径把单元发布为 `@play-rho/std`
  （版本与其余包同法同步）；`import "std/x"` 长出 node_modules 一腿——
  声明覆盖，其次安装的 `@play-rho/std`，再次捆绑的 std；`[dependencies]`
  长出 npm 拼法 `words = { npm = "^4.0.0" }`：`import "words/mod";` 在
  最近的 `node_modules/words` 下解析（约定：rho npm 包把 `.rho` 文件放在
  包根；安装是 npm 的事，编译器从不抓取，缺安装即清单错误并指名命令）。
- **闭包参数在新手最先写的地方会推断了** —— 轻闭包 `fn(x) => x * 2` 在
  两类位置上从期望的 fn 类型拿到参数类型：内建枚举方法路径
  （`Result.mapErr`、`Option.map`/`andThen`）与泛型调用点——非闭包实参
  先把类型参数绑住，被推迟的闭包再读替换后的参数类型。什么都绑不住的
  参数保持诚实的墙，话术现在指向显式类型实参这颗阀门。
- **std/pdf —— rho 会写 PDF 了** —— 文档构造器（页、矢量操作、三位小数
  拼写、在参数序号处拒绝）、`drawText`（base-14 Helvetica 快路径文本，
  Latin-1/WinAnsi 映射法则）、`drawTextGlyphs`（走 `font.glyphPath` 的
  诚实文本，advance+kern 笔距推进）与 `writePdf` 的确定性字节精确 xref
  布局。验证是真的：qpdf `--check` 干净，pdftotext 提取快路径文本而提不出
  字形轮廓文本，每个钉住的输出都与独立的孪生写入器逐字节对过。
- **网站的信息架构，连同第一份实证** —— docs/site-plan.md 给出 go.dev 式
  的信息架构（Docs / Lib / Playground / Changelog / Repo）、旧到新的 URL
  映射与静态重定向页，以及网站的预算与页面契约；同一批变更带来实证：设计
  token（明暗双色）、新 chrome（顶栏、分组导航、抽屉、页脚），以及在新
  体系中重写且 zh 面完好的着陆页。
- **一个 std 函数一个家** —— 兼容别名层在 npm 发布冻结它之前删除：
  `sort.concat/slice/copyOf` → `arrays.*`、`iter.reverse` →
  `sort.reverse`、`color.alphaOf/combineAlpha/blendChannel` → `image.*`
  （版本按 break-rides-minor 法则：sort 1.4.0、iter 1.1.0、color 1.1.0）。
  `regex.split/replaceAll` 被判定不是别名——它们收一个模式，正是 regex
  保留的操作。
- **调用点显式类型实参：`id[i32](5)`、`Map.new[K, V]()`、
  `Result.Err[T, E](e)`** —— 命名的被调用者（裸 `f`、模块路径、枚举变体
  构造器或内建构造糖）可在调用的 `(` 之前携带 `[T, U]` 列表；它按位置映射
  到被调用者的类型参数上，且可以是它们的前缀——每个写出的实参被固定，
  尾部继续从调用实参推断，调用方的期望依旧不绑任何东西。这解锁零样本
  构造器（`newStack[i64]()`、`Map.new[string, i32]()`、`Array.new[T](n)`、
  `Result.Err[i32, string](e)`、`Option.None[i32]()`）。解析从不改写
  索引形状——仅当列表拼出类型且紧跟 `(` 时才消费，所以 `a[i]`、
  `xs[a..b]` 与 `fns[0](x)` 保持原义——列表不能意指的每个被调用者都在新
  E0220 家族里拒绝，指名它是什么、能用的拼法是什么。
- **std 自己的代码吃自己的糖** —— pqueue/deque/random/math 各处
  换上自家惯用法，另有七个可运行的 std demo 驱动
  （base64、checked、deque、inflate、parse、time、wav）加入套件。
- **ParseErr.pos 指名跨过的那一位数字** —— 整数越界现在报告第一个使其
  无可表示值的数字（"2147483648" 停在下标 9，"-2147483649" 停在 10），
  经对独立 BigInt 参照的 3788 输入差分扫描验证。
- **std/text 学会折行** —— `text.breakPoints` 在精选的 UAX #14 子集下
  回答裸的"之前可断"位置（每个空格串在其末尾一个机会，Han/平假名/片假名
  连续段内每一对，CJK 与拉丁相遇的文种行边界），禁则守卫否决 13 个开括号
  之后与 27 个闭括号之前的断点；`text.lineBreaks(text, maxWidth, measure)`
  在这些块上贪心首适应，带调用方提供的量测器（字符网格，或真实排版用的
  std/font advance+kern），尾部 ASCII 空白被削去，超宽的不可断块独占一行
  ——绝不丢弃、绝不劈开。text 1.6.0。
- **每个 std 单元都会说文档系统了** —— 其余 37 个单元迁入文档注释表面：
  全部 40 个单元共 89 个文档块，每个都编译、执行、泄漏检查并以真实运行的
  输出钉住；每个 /std/<unit> 页渲染模块引言、小节与带复制按钮的高亮围栏，
  搜索索引携带每个单元的散文。
- **桌面 demo：rho 跑进 Electron** —— demo/electron 是真实的桌面应用：
  一个窗口、对真实 std 单元做去抖击键类型检查的等宽编辑器、带网站 5 秒
  worker 限额的 Run/Stop、流式 stdout/stderr 面板，以及渲染为图片的 PPM
  输出。
- **npm 双向都有，靠运行证明** —— demo/interop/npm-interop：用
  `rho build --lib` 构建的 rho 库打包为带生成 glue 与类型声明的 npm 模块，
  被普通 Node 项目经 `file:` 安装消费（RFC 自己的测试向量通过）；以及
  rho 程序经其 externs 调用真实的 npm 包（pluralize、leven）。编译器与
  CLI 无需任何改动。
- **经索引位点的字段写：`items[0].n = 5` 能编译了** —— 可变、可寻址基底
  （`let mut` 的结构体数组绑定、其上的字段链、嵌套索引）之上的索引表达式
  产生 PLACE，赋值因此改写数组自己槽位里的共享元素对象（链上零 RC 操作，
  数组按借用读取）；对整个堆字段的重写恰好释放一次元素旧字段引用，
  复合形式（`items[0].n += 1`）与值结构体字段走同一位点。可变性法则是
  字段法则的——链必须到达 `let mut` 绑定——真正值形状的链保持 E0200
  家族并点名原因，经索引步进的 mut 方法调用依旧拒绝（E0218 不变）。
- **编译器：常量折叠/传播 pass 落地** —— 新 IR pass 坐在用户函数内联
  之后：把非堆标量局部绑定为编译期值，把已知操作数上的纯操作折叠为该
  操作的精确结果，区域内 CSE 纯标量计算，并恰好移除自己改写造成的孤儿
  生产者。安全法则：每个折叠值与发射的 wasm 指令所答逐位相同（回绕、
  移位计数掩码、经 `Math.fround` 的 `f32`、`-1.0 * 0.0` 到位精确的
  `-0.0`）；陷阱形除法不折叠；浮点只在每个操作数与结果都有限时折叠；
  只有非堆标量被改写，RC 纪律照旧。其动因形状——`k() =
  360.0 * pi() / 180.0` 的 `x += k()`——折叠为一个 `f64` 常量。
- **std/color：展示程序曾各自手搓的颜色单元** —— 带严格构造器的
  `Color { r, g, b }`（`rgb(r, g, b) -> Result[Color, ColorErr]`）、24 个
  具名常量、保 alpha 与弃 alpha 两法的十六进制解析与格式化（拒绝话术按
  字符下标，绝不对敌意字节陷阱）、整数 HSL 对（四舍五入、360 回绕）、
  t 取 0..255 的定点 `mix(a, b, t)`、WCAG 对比度 x100（黑白恰为 2100），
  以及其 base 16 直接读自具名常量的终端 `ansi256`/`ansi16` 最近匹配法则。
- **字符串插值里的格式规约（`"${expr:spec}"`）** —— 逐旋钮的 std/fmt.Spec
  语义：浮点上 `.N` 是精确定点形（对二进制值远离零取整——`0.125:.2` 是
  `0.13`、`2.675:.2` 是 `2.67`、`-0.001:.2` 打印 `0.00`），字符串上是按
  字符的安全截断；`N` 是最小宽度（数字右对齐、字符串/`bool`/`char`
  左对齐），`<` 强制左，`0` 在符号后补零（`-42:08` 是 `-0000042`），`+`
  恰好给不打印 `-` 的体加前缀，`x`/`X`/`o`/`b`/`d` 选进制。旋钮按 Rust
  顺序从左向右读；`.` 路径调用与结构体字面量的字段冒号绝不被读成规约；
  坏语法在编译期拒绝（E0100），不适用于表达式类型的规约在类型检查拒绝
  （E0200），既无内建形式也无 `Show` impl 的堆类型保持点名该 trait 的
  指名拒绝。
- **相互尾递归消除** —— 调用图中每个成员内调用都是尾调用的强连通分量
  消除为一个隐藏的 trampoline：`ping`/`pong` 交替尾调用现在跑到 1,000,000
  层深（未消除的形状在深度上限 5000 处陷阱），树形负载得到自递归已有的
  同一条常数栈法则。资格法则按组件全有或全无——任何非尾的组件内边或任何
  成员被闭包捕获的参数取消整个组件的资格，保持平凡、正确、受深度约束的
  递归（钉住在配置的 `depthLimit` 处陷阱而不是误执行）。
- **可变方法：`fn bump(mut self)` 落地** —— 被调用者收到调用方对象的
  BORROWED 视图：调用点不 retain，被调用者不 drop，改动经每一个别名可见。
  接收者必须是可变位点——`let mut` 绑定或其上的字段链；调用结果、字面量、
  不可变根与经调用或索引步进的路径被拒绝——体内 `self` 可变但绝不可移动
  （`return self` 做 dup）。拒绝住在保留家族 E0218，每位点一条诊断，点名
  载体与变通（trait、运算符 impl、枚举、值结构体接收者，方法值，`self`
  的闭包捕获，对 `self` 的整体绑定赋值，裸类型参数上的 mut 调用）。
- **文档注释长大：模块文档、具名小节、被测试的示例** —— 开启文件的
  `///` 连续行是模块的文档；`# 具名` 小节头与围栏代码块由一个共享的零导入
  模块解析，`tools/doc-examples` 编译 `std/` 与 `examples/` 每个文档行里的
  每个围栏 rho 块（`// expect-print:` 行让它运行并零泄漏地钉住 stdout；
  一个刻意破坏的 fixture 以指名谎言的方式让套件失败）。消费者：`rho doc`
  渲染模块文档与逐条目小节；LSP 把文档行挂到 fn hover、impl 方法 hover、
  结构体字段补全与签名帮助上；网站的 std 页面长出模块引言、作为真实子
  标题的小节与高亮围栏。fmt、json、math 全面迁移。
- **语言工效面落地：`loop`、分支体 `return` 与顶层常量** —— `loop {
  BODY }` 是关键字；没有 `break` 的体被证明发散——检查器把它当作
  `return` 对待其后的一切（其后代码不可达，fall-through 规则也不需要尾
  return），标签经 `while` 所用的同一机制解析，表达式位置以"仅语句"法则
  拒绝。`return` 可以是不带花括号的 match 分支体，且可证明发散的分支不向
  汇合贡献类型。顶层常量：`const NAME: T = EXPR;`（注解必需；`pub` 接受
  且无效——常量没有可导出的运行期存在；初始化表达式必须是标量字面量并
  遵守注解；每个使用点内联字面量；常量混编为 `module.NAME` 并走普通导入
  法则）。E0217 是新家族；LSP 长出关键字、整形片段、常量 hover/补全/
  大纲符号、导航、重命名与 workspace 符号。
- **bench 页：rho 对 JavaScript，在你的浏览器里实时跑** —— 实验室的四个
  内核（mandel、fir、luma、fnv）以 `pnpm bench` 所测的同一份源码在浏览器
  内编译，在 worker 里对同算法形状的手写 JavaScript 孪生运行。方法论写在
  页面上，双语：任何计时之前的正确性门（实验室记录的校验和，精确）、一次
  不计时的预热，随后每实现至多九次计时运行，报告中位数与 p25–p75 四分位
  ——绝不取均值。SIMD 条件是真能力探测，驱动三态变体单选（fir 携带 SIMD
  变体；mandel、luma、fnv 逐内核说明为何没有变体）；实时表恰好引用一个
  实验室数字——实验室自己的 rho ÷ JS 比值——不混任何东西。
- **std/image 1.1.0：合成表面——RGBA、alpha 与覆盖蒙版** ——
  `Rgba { w, h, pixels }` 携带精确的整数 alpha 法则（`alphaOf`、
  `combineAlpha`、`blendChannel`——不透明绘制逐位写入），操作有
  `rgbaNew`、`rgbaFromImage`、`over`（source-over）、`plus`（加法、饱和）、
  `erase`、`maskOnto`（抗锯齿原语）与 `imageFromRgba`（压平：alpha 丢弃，
  alpha 唯一的丢失点）；解码长出 `decodeRgba`、编码长出 `encodePngRgba`
  与 RGB 对并肩，调色板 `tRNS` 仅对颜色类型 3 依从；`Mask { w, h, cov }`
  是逐像素 0..255 覆盖表面，由 std/geom 的 `fillRingsCov` 精确填充。头里
  点名不做：色彩管理、浮点预乘算术、精确的非预乘 source-over。
- **std/geom 1.2.0：`fillRingsCov`，填充的抗锯齿覆盖孪生** —— 与
  `fillRings` 相同的拒绝与机制，但一个 span 把精确的逐像素覆盖画进
  std/image 的 Mask：每像素行采样四条子扫描线而水平积分保持精确，四舍五
  入量化为一个字节，轴对齐形状答出精确的四分格字节（四分之一 64、一半
  128、全满 255）。`fillRings` 保持精确硬边法则——两条路径都是一等公民。
- **showcase/imgkit 采纳覆盖表面** —— 新驱动端到端证明层合成走新 std
  表面：同一批设备路径经 `fillRingsCov` → `maskOnto` 在 RGBA 画布上互相
  合成两个形状，RGBA PNG 往返保持 alpha 完好。
- **spec：数据布局三件套完成设计** —— 值结构体、`[T; N]` 定长数组与切片
  在 spec §2 的"(designed, not yet shipped)" 头下携带其法则，含拒绝码
  （E0214/E0215/E0216）与值类型 → 定长数组 → 切片的计划发布顺序。
- **Show trait：对用户类型的 `println` 与 `${…}`** —— 语言的唯一打印契约
  `trait Show { fn show(self) -> string; }`，是运算符 trait 之侧编译器
  提供的声明。打印门放宽：携带 Show 的类型经其 impl 渲染（用户 impl，或
  按需物化的编译器默认打印机——每个被打印类型一个，不打印用户类型的
  模块一无所增），可能携带却未携带的类型以点名 trait 的拒绝回答。默认
  渲染走源码形状——`P { x: 1, y: 2 }`、`Fork(Tip, 20, Tip)`、
  `(3, "wasm")`、`[1, 2, 3]`、`{"rho": 4}`、`Bytes` 以 `0x` 前缀小写十六
  进制、`Some(..)`/`None`、`Ok(..)`/`Err(..)`——在两条法则下：直接打印的
  字符串是裸文，嵌在复合体内则按词法器转义带引号打印；`Map`/`Set` 按其
  循环顺序打印，声明而非排序。`dyn Show` 从对象安全规则自然落地；
  std/test 长出 `eqShow[T: Show]`；`rho doc --builtins` 带 Traits 小节。
- **std/font：TrueType（sfnt）轮廓字体可解析** —— sfnt 目录、`cmap`
  格式 4 与 12、`loca`/`glyf` 二次轮廓（隐含曲线中点、偏移与变换下的
  复合字形）与 `kern` 格式 0 字距——GPOS 与 CFF 是点名的 v2 边界。
  敌意输入法则：每次读取都按其所属 span 做边界检查，截断或手工破坏的表
  经 `errMsg` 回答指名的 `FontErr`——绝不陷阱。API：`faceNew(data) ->
  Result[Face, FontErr]`、`glyphPath(face, codepoint)` 与 `glyphPathById`、
  `metrics(face, size)`、字体单位的 `advance`/`kern`，以及 `pathPoly`/
  `pathPolyT`——Path 经 `geom.flattenQuad` 展平为可直接喂给
  `geom.fillRings` 的 `geom.Poly`。
- **std/geom + std/svg：弧线与描边** —— std/geom 的
  `strokeOutline`/`strokePath` 把一条折线转成描边覆盖的填充轮廓：开放路径
  两端的 `LineCap.Butt/Round/Square`、每个角的 `LineJoin.Miter/Round/
  Bevel`、SVG 的 miter 上限法则，以及零长子路径法则（butt 无、round 圆盘、
  square 方块）。std/svg 的 `A`/`a` 加入子集——W3C 端点到圆心转换（相同
  端点省略该段、零半径退化为 lineto、负半径取绝对值、越界半径按附录
  F.6.6 放大），弧线劈成精确的三次切片，乘用与 `C` 命令相同的变换 + 展平
  机制。两单元 1.0.0 → 1.1.0。
- **`if let PATTERN = EXPR { ... } else { ... }` 与
  `while let PATTERN = EXPR { ... }`** —— 两臂 match 摊平拼法。模式语法、
  绑定规则与降级都是 match 自己的：模式必须可反驳（不可反驳的被拒并点名
  `bind with 'let' instead`），绑定活在赢得它们的分支里，`else if let` 链
  读起来是平的，格式化工具把两种形式原样打回。
- **`main` 可以返回 `Result[T, E]`** —— ok 类型留在 main 已接受的状态
  类型之内，错误类型必须可渲染。`Ok(v)` 就是 main 返回的值；`Err` 以一条
  指名 stderr 行使运行失败——`error: <载荷> at <file>:<line>:<col>`，载荷
  按 `print` 渲染，位置点名 main 中退出的位点——随后在每个引擎下都以非零
  退出结束。陷阱记录携带 kind 7、位点偏移与载荷字符串地址，`rho test`
  在失败报告里引用它。
- **`std/math` 长出具名常量 `pi()` 与 `e()`** —— 返回精确双精度数的纯
  函数（`pi` 逐位就是 `acos(-1.0)`）。
- **`Option[T]` 与 `Result[T, E]` 携带内建方法表面** —— `isSome`/`isNone`
  与 `isOk`/`isErr` 回答变体标签；`unwrapOr(fallback)` 回答载荷或兜底且
  接收者完好；`map(f)`/`mapErr(f)` 围绕一参函数的答案重建枚举；
  `andThen(f)` 链接返回同一内建枚举的函数。`unwrapOrDefault` 刻意缺席——
  rho 没有堆载荷可回退的 `Default` 法则。`rho doc --builtins` 记载该表面；
  LSP 补全与签名帮助列出它。
- **结构体更新语法：`P { x: 7, ..base }`** —— base 必须是同一结构体类型，
  列出的初始化按书写顺序先求值并覆盖，每个未列字段从 base 逐字段拷贝，
  base 被读、绝不被消费。`P { ..base }` 就是纯粹的逐字段拷贝。
- **`char` 可字符串化、可追加** —— `'x' as string` 是持有该标量 UTF-8 的
  新鲜单字符字符串，`s += c` 原位追加裸 `char`（摊销的，无中间单值字符串）。
  `+` 保持仅限字符串：`s + c` 被拒并点名两个可行拼法。
- **LSP lint 语出 W0206：直接引用环** —— 把结构体值存进自身槽位的赋值或
  `push`（`a.next = Option.Some(a);`、`a.kids.push(a);`）是引用计数无法
  释放的引用环，该形状现在在写入处被检查；消息点名修法——一侧改用
  `weak`（`weak_new`/`weak_upgrade`）或移除自引用。正当形状按声明的理由
  保持安静：链式步进、字段写回、`weak` 拼法、自引用类型定义，以及两步
  互环——退出时泄漏检查仍是它们的探测器。
- **spec：可变方法（`mut self`）完成设计** —— 借用接收者法则写入 spec §2
  的"(designed, not yet shipped)" 头下：被调用者收到借用视图，接收者必须
  是 `let mut` 绑定或其上的字段链，体内 `self` 可变但绝不可移动。
- **值结构体落地** —— `value struct Name { ... }` 是带一个前置（上下文）
  修饰符的结构体声明，内联存储：无堆对象、无 RC、每个标量字段一个 wasm
  局部，每种拷贝——赋值、实参传递、方法接收者——都是那些字段的纯拷贝。
  字段必须非堆，在声明处与每次泛型实例化处复查，有限布局法则拒绝自包含；
  成员顺序是共享的同一顺序（组的 wasm 局部、容器对象内的字节偏移、展平的
  参数 ABI）。被拒位置（函数返回、闭包捕获、`dyn` 装箱、`Array`/`Map`/
  `Set` 元素与键、枚举载荷、`weak[T]`、导出/extern 边界，堆类型或自引用
  字段）携带指名载体与变通的 E0214 指名诊断。`value` 在其他一切位置仍是
  普通标识符。
- **定长数组落地** —— `[T; N]` 是恰好 `N` 个元素的内联非装箱序列，按
  同型成员的值结构体法则构建；`N` 是普通正整数字面量（`[T; 0]` 拒绝），
  元素法则是值结构体法则的孪生——仅限非堆。索引 `a[i]` 的 `i` 是 `0..N`
  内的编译期整数字面量——越界或计算出来的落进 E0215 家族（点名长度与
  合法范围的类型错误，绝无运行期陷阱），指名的替代是 `for v in arr`
  （展开的元素序列）与 `arr.toArray()`——通往堆 `Array[T]` 的唯一拷贝
  出口。整组赋值逐元素拷贝，参数走展平元素 ABI，字段在堆对象内内联嵌入。
  拒绝携带值结构体法则的 E0214 指名诊断。
- **切片落地** —— `xs[start..end]` 是 `Array[T]` 或 `Bytes` 区域上的借用
  视图（三个视图字，普通成员拷贝，绝不是堆对象）。表面：创建、`len()`、
  元素访问 `s[i]` / `s[i] = v`、再切片 `s[a..b]`、`for v in s` 与
  `for i, v in s`，以及 `getUnchecked`/`setUnchecked`。只有
  `Array[T]`/`Bytes`/`Slice[T]` 的具名绑定可被切片——调用结果或字段路径
  没有作用域能保护视图的属主；切片一个绑定会移动它（该名字此后被静默，
  消息点名再切片拼法作为回头路）。outlives 法则记录每个视图的根属主
  作用域，视图被赋进更浅作用域时触发（E0216）；越界陷阱、绝不收敛。
  返回、闭包捕获、`dyn` 装箱、集合元素、枚举载荷、字段与导出/extern 边界
  都以视图的话音拒绝；语法只拼两个界（`xs[..end]`、`xs[start..]`、
  `xs[..]`——其余是指名的 E0100）。
- **语言服务器学会结构体更新表面与 impl 内部** —— 结构体字面量字段补全
  恰好提供该结构体尚未提供的字段，`..` 槽位正确地不提供任何字段状物；
  真正的发现：impl 方法体内的一切都曾不应答（`self.`、接收者、局部与
  hover 恰在真实代码所在之处死掉）——现在都活了；枚举变体与构造器 hover
  遵守遮蔽门；签名帮助的活动参数跟随光标。
- **发布门系统落地** —— spec/release-gates.md 写明 11 行门表，
  spec/versions.md 写明 0.x 之下的包 semver 法则、ABI 格式版本法则、std
  单元版本与弃用阶梯，`tools/release-gate.mjs` 以硬性绝不发布法则跑全套。
  workflow 长出第五个公共包（`@play-rho/vite-plugin`），/bench 页发布诚实
  的引擎记录。
- **示例：`fmt.spec()` 的列设置之舞消失** —— 五个表格示例现在每列拼一条
  不可变结构体更新——`let col = fmt.Spec { prec: 4, ..fmt.spec() };`——
  乘结构体更新语法；打印字节照旧钉死。具名/关键字实参经权衡后拒绝承担此
  重负。
- **TypeScript 边界上的 i64 是 `bigint`，由测量决定并钉死** ——
  `rho build --lib`
  的产物集把 `bigint` 直通，生成的声明对每个 i64 单元都写 `bigint`：导出、
  参数、`Array[i64]` 元素、`Option`/`Result` 载荷与双向 extern；`number`
  实参是编译错误，未标注则是点名参数的 `TypeError`。number 默认值每次
  调用都要付一次转换并引入 2^53 之上的舍入 bug 类——没有可选开关；带
  守卫的配方（`BigInt(x)` 进；|y| ≤ 2^53 − 1 时 `Number(y)` 出精确）在
  interop 页以英文与中文记载。
- **示例：展示程序覆盖到诚实的 std 面** —— 六个展示落地：`68-bigint`（越过
  i64 墙的 34 位精确算术）、`69-json`（严格解析、Int 对 Float 的数字法则、
  结构相等）、`70-text-encodings`、`71-random-shapes`、`72-sort-once` 与
  `73-bytesio-format`（一个真实的小容器双向写入与读回）。
- **std/geom + std/svg：向量几何与诚实的 SVG 路径填充** —— `std/geom`
  携带仿射变换（SVG `matrix(...)` 形状、拒绝恰好奇异行列式的代数精确
  `matInvert`）、贝塞尔求值器（t = 0 与 t = 1 逐位返回端点）、容差内的
  自适应展平、Liang-Barsky 线裁剪、奇偶点测，以及扫描线多边形填充：像素
  中心在 (x + 0.5, y + 0.5)、半开顶点法则、单环或多环 `Poly` 上的非零与
  奇偶绕法（洞可组合；环绝不搭桥）、中心坐标系里半开 [xa, xb) 的 span
  ——接缝是记录在案的法则，不是意外。`std/svg` 是其上的渲染器：`d` 属性
  子集 M L H V C S Q T Z 及相对孪生、含隐式分隔符的 SVG 数字语法、M 的
  隐式 lineto 与 S/T 反射法则。没有 <text>、没有渐变、没有弧线、没有
  描边——子集之外的任何东西都解析为指名的 `SvgErr`（`Unsupported` 点名
  字母、`Malformed` 点名字符、`errPos` 给出 `d` 内下标），绝不猜测形状，
  且路径行走完全结束后才动第一个像素。新单元，1.0.0。
- **std/video 写出 y4m** —— `video.write(spec, frames)` 恰好发射一条规范
  流：按 ffmpeg 自己的参数顺序排的头行（对 ffmpeg 生成的文件逐字节验证），
  随后每帧一条裸 `FRAME` 行加平面字节。颜色标签是读取器接受的两种
  （C420mpeg2、Cmono）；site 变体重写为 C420mpeg2——重写不携带的头细节
  仅此一项，记载而非猜测——非逐行流事实直接拒绝。每个事实与每帧的平面
  长度都在第一个字节发出之前检查。单元升至 1.1.0。
- **类型化标量数组加入零拷贝视图模式** —— `[web.views]` 配置现在覆盖
  `Array[i32]`、`Array[i64]`、`Array[f32]`、`Array[f64]` 与 `Array[char]`；
  视图模式的结果是结果对象载荷区域上精确的类化类型数组（`Int32Array`、
  `BigInt64Array`、`Float32Array`、`Float64Array`、码点用 `Uint32Array`），
  乘字节视图的法则不变（一个注册表、`release(view)`、视图在可能增长内存
  的调用之前有效）。`Array[bool]` 被诚实排除：JS 没有布尔类型化数组，而
  普通 `boolean[]` 无法别名模块内存。
- **集合按拷贝跨越** —— 类型化标量数组以参数与结果跨越 JavaScript 边界，
  走同一指针/长度契约，每种元素类型自己的边界类码（rho_abi 8..13）。参数
  收普通 JS 数组或精确的类化数组类；任何分配发生之前每个元素都被验证，
  错元素是指名参数与元素下标的 `TypeError`。结果以从模块内存拷贝出的新鲜
  类型化数组返回。数组也嵌在复合类之内跨越（逐元素验证并带
  `grid.data[2]` 这样的指名路径）；仅导出侧——extern 暂保平标量/缓冲集。
- **JS 比较器驱动 rho 排序，端到端** —— rho 导出的排序经标量 `extern`
  在调用中途 N 次调用宿主提供的 JavaScript 比较器，生成的 glue 原样传递
  JS 函数。反方向——rho 闭包作为 JS 可调之物穿出——仍是设计草图。
- **九个展示程序把 `examples/` 推到全标准库覆盖** —— 此前无例的单元一例：
  `54-bits.rho`、`55-bitset`、`56-checked`、`57-hex`、`58-ini`、`59-props`、
  `60-test` 与 `61-time`，每个都带验证过的 `// expect:`/`// expect-print:`
  头与双语标题的画廊卡片。
- **`examples/62-extern-clock.rho` 是首个可运行的 extern 展示** —— 它
  自行声明两个 `rho_clock` extern，只钉诚实宿主会遵守的法则（单调排序、
  非负跨度、固定时刻之后的有限墙读数）——绝不钉原始读数。示例可在其元
  数据头声明 `// externs: <namespaces>`，测试挂具从宿主侧函数表绑定每个
  被点名的命名空间。
- **两个展示程序补上最后的特性覆盖缺口** —— `52-function-overloads.rho`
  把重载集当作独立课题教授，`53-simd.rho` 是首个运行在 `V128` 与
  `std/simd` 之上的示例。
- **编译 profile** —— 清单中的具名构建配置：`[profiles.<name>]` 表拼出与
  `[build]` 相同的键外加两个新键（`simd`、`debug`），`rho build --profile
  <name>`（`rho run`、`rho test`、`rho package` 同）选中它。优先级法则
  是一条链：编译器默认 < `[build]` < 选中 profile < 命令标志。特性矩阵
  拒绝不安全的组合：显式 `max-pages` 对上的 `fixed-memory`、`--wasmtime`
  下的 `oom = "hook"`，以及对着调用 SIMD 内建的程序设 `simd = false`——
  每个调用点都以新的指名诊断 E0213 失败。`simd` 门是编译器第一个构建
  特性门（定宽 SIMD 提案在 Chrome/Edge 91、Firefox 89、Safari/iOS 16.4、
  Node 16.4 与 Deno 1.9 落地——带 v128 的模块在更老引擎里根本不加载），
  @play-rho/vite-plugin 把该部署法则自动映射到项目的 browserslist 上
  （证明不了的地方保守处理；`rhoPlugin({ simd: ... })` 总是赢）。`debug`
  键编译此前仅 API 可见的 `debug_assert` 检查。
- **语言服务器的编辑器表面全套落地** —— 全文档语义高亮在 VS Code 里接出
  真实着色（`semanticTokenScopes` 把每个图例 token 类型映射到语法已在
  涂的 TextMate scope）；lint 语继续：W0204（计算出一个被保有的值又丢弃
  的表达式语句）与 W0205（两个计算出的浮点之间的 `==`/`!=`——警告点名
  一个 epsilon 而不是给出修法）；`textDocument/inlayHint` 能力在检查器
  推断出注解的每个 `let` 之后打印 `: T`。
- **整数位内建与无符号视图** —— 与浮点数学内建完全同法、架在
  `i32`/`i64` 接收者上的方法：`rotl(y)`/`rotr(y)`、`clz()`/`ctz()`/
  `popcount()`（按接收者自身宽度回答）、`byteswap()`、`udiv(y)`/`urem(y)`
  （两个操作数都按无符号位模式读，仅零除数陷阱）与 `shr_u(y)`。旋转与
  移位计数按宽度掩码（wasm 法则）：`rotl(x, 32)` 是 `x`，
  `shr_u(x, 33)` 是 `shr_u(x, 1)`。`std/bits` 在其上长出无符号排序层：
  `cmpU32`/`cmpU64`（位模式上的 -1/0/1）与 `u32Decimal`/`u64Decimal`
  （完整的无符号十进制文本）。静默回绕算术法则不动。
- **`std/case`** —— 新单元，承载字节转换够不到的字母块上 Unicode 的简单
  一对一大小写映射（Latin-1 Supplement、Latin Extended-A/B、希腊与科普特、
  西里尔）。`case.upper` 与 `case.lower` 对表二分；完整映射不是一对一的
  字符（ß、多字符情形）与块外的一切原样通过。该单元刻意可选加入：目标
  表乘在字符串字面量里，把它们留在 `std/text` 之外，文本导入者的未用导入
  DCE 预算毫发无损。
- **集合构造器补齐预分配家族** —— `Array.new(n)`、`Map.new(n)` 与
  `Set.new(n)` 加入 `Bytes.new(n)`：`Array.new(n)` 是缓冲区可服务 `n` 次
  追加再增长的新鲜空数组；`Map.new(n)`/`Set.new(n)` 预定哈希表容量
  （不小于 `n` 的下一个 2 的幂，绝不低于 8 槽起步）。低于起步的计数收敛
  到起步值；容量对 rho 代码保持不可观测。
- **`std/text` —— ASCII 之外大小写映射的字节段一半** —— `toUpper` 与
  `toLower` 现在也按单差路径映射 LATIN-1 带重音字母（乘号与除号除外）。
  其余保持记载的直通（µ、ß、希腊、西里尔——需要它们的调用方去找
  `std/case`）。
- **`std/inflate` —— DEFLATE 的编码一半** —— `deflateRaw` 跑一遍贪心
  LZ77，返回存储、固定 Huffman 与动态 Huffman 三种编码中最小的那个；
  `deflateFixedRaw` 与 `deflateDynamicRaw` 各自钉住一条路径；
  `zlibCompress` 与 `gzipCompress` 以 RFC 1950/1952 信封与校验值包装胜者
  （输出是输入的纯函数）。每个编码器函数都是全函数（不存在错误情形），
  每个往返都查两遍：经单元自己的解码器与经 Node 的 zlib。
  **std/image 的 `encodePng`** 把 IDAT 流切换为单元自己的 DEFLATE，不再用
  存储块（512x512 缩放栅格的 PNG 从 787 KB 降到 380 KB）。
- **`std/random` —— 均匀核之上的分布** —— `nextGaussPair` 与 `nextGauss`
  （Marsaglia 极法）、`nextExponential`（逆 CDF，恒正）、`nextBernoulli`
  （p <= 0 为假、p >= 1 为真、NaN 为假），以及 `shuffle`（对拷贝做
  Fisher-Yates——输入数组原封不动——n! 个排列恰好等概率）。
- **另两个展示程序** —— `48-compress.rho`（一个日志语料按三种方式压缩）
  与 `49-case-map.rho`（一句混排文字穿过两层大小写），接入网站画廊。
- **语言服务器补全 extern 特性的命名空间** —— extern 声明的模块串内，
  补全提供文档 extern 已在使用的 wasm 导入模块；接收者与某个类型名不区分
  大小写精确匹配的点位，补全该类型的成员；extern 的 hover 携带宿主提供
  的标记，指名它导入的 `(module, field)` 对与 `rho run --extern
  ns=shim.mjs` 绑定。
- **语言服务器的插入与命名表面** —— 类型位置补全的泛型类型以完整括号
  形式到达（`Array[${1:T}]$0`），因为注解里的裸 `Array` 还不是类型；命名
  法则的 camelCase 一半长出自己的 lint W0203——名字以大写开头的函数、
  方法、参数或局部绑定每声明警告一次，消息携带建议拼法，并带一个跨文件
  应用、落进可编译程序的重命名 quick fix。
- **std/regex：线性时间正则表达式** —— 模式编译为 Thompson NFA，匹配对
  每个输入字节模拟活状态集，匹配时间恒为 O(模式 × 输入)——引擎不可能
  回溯。一切需要回溯的东西都在编译期以定位的 `RegexErr` 拒绝并点名法则：
  反向引用、环视、词边界、十六进制转义、具名组、内联旗标。字符类、锚、
  贪婪与懒惰重复、控制转义与 split-keeps-trailing-empties 法则对着宿主
  RegExp oracle 钉死。单元以 1.0.0 加入版本表第 37 行。
- **CLI 的开发者体验** —— `rho test` 长出 `--filter <name>`（可重复、
  OR 语义、一无所获时退出 1 并指名错误——拼错的过滤器绝产不出空的绿灯
  运行）与 `-q`（安静）；`rho fmt` 长出 `--diff`（将做格式化的统一 diff，
  文件不动，退出 1），并接受 `--check --diff` 同用；`rho check` 不再只报
  第一个错——每个文件的诊断都打印，随后按文件汇总收尾；`rho new <dir>`
  搭建开箱即绿的最小可运行项目。
- **死代码与遗留清理，删必有据** —— 每个删除都携带证据：解析器的
  set-path 防御臂与 wasm 扫描器从不出现的 `v128.const`/`i8x16.shuffle` 臂
  移除，七个孤儿 barrel 再导出离开编译器索引；有意保留并带证明的：发射器
  的 `binOpOpcode` 默认臂与 CLI 的无 rho_abi 分支。任何源码里
  TODO/FIXME/XXX/HACK 标记清零。
- **playground 甩掉累赘** —— 页面底部的帮助块整体删除；编辑器长出右键
  菜单（Format、Rename——按光标构建）与悬停工具条（Format、Run，空闲时
  藏起）；Rename 只有 F2 快捷键与右键菜单；恰好保留一个 Run 按钮（导出
  面板每行按钮改标 Call）；示例选择器移到文件列表上方。
- **优化器学会完整常量行程展开——fir 开始跑赢 Rust 参照** —— 行程数是
  编译期常量的计数循环被改写为直线函数体拷贝（守卫：行程 2..64、函数体
  ≤ 512 条 IR 指令、每函数 ≤ 8 次展开）；索引可解析为一次性写常量的元素
  位点把整个地址折进 memarg 偏移；乘字槽的 f32 位直接发射 `f32.load`/
  `f32.store`。fir 内核实测 27.76 ms → **12.6 ms**（rho/rust 1.23 →
  **0.59**），校验和逐位相同；工作途中落出并修好两个真 bug（遍历的路径
  还原哨兵截断嵌套循环；值结构体的组形状在展开拷贝里未被重映射）。
- **std 参考页长成真文档** —— 每个单元页渲染每个 pub fn 带源参数名的
  真实签名、真实渲染的文档注释、逐条目 `#` 锚点与两级粘性目录，搜索索引
  为每个被记载的条目各长一条；索引页把单元卡片归入 7 个双语标注小节；
  陈旧的拼死计数从导语里死掉——卡片就是计数。
- **build-profiles 指南逐条对过代码** —— 指南 build-profiles 停靠点
  的每条主张都对着代码验证，`rho build --help` 修好两处真实出入
  （build-options 段漏了 `simd` 与 `debug`；profile 携带与 `[build]` 相同
  的 9 个键）；README 长出 Build profiles 小节。
- **用 rho 写就：LaTeX 数学排版器——大项目证明，连同它带出的可用性发现** —
  — `showcase/mathpaper/` 是 2,477 行纯 rho，解析 LaTeX 数学子集、在度量
  驱动的盒模型上布局、渲染描边路径 SVG（绝无 `<text>`）。着陆页在构建期
  经真实管线渲染六个公式（构建对漂移即失败）。项目带出的可用性发现本身就是一份交付物
  ——8 条带 file:line 证据的排序发现：格式化工具把 `'\0'` 打印为
  裸 NUL 字节、`return` 不能做 match 分支体、没有发散型循环、没有顶层
  常量、单行 `if` 表达式从未在格式化后幸存、类型上的 `pub` 按位置意味着
  三种事、std/text 的字符谓词收 `i32` 而非 `char`、std/fmt 差一点就提供
  发射器需要的定点 `-0` 吸收。
- **内核墙悉数重测——fir 的胜利获得确认** —— 每个内核由真实挂具重测、
  全部 24 个字段校验和逐位相同：**自常量行程展开以来 fir 跑在 Rust 的
  0.57x**，预分配到位后 fnv 为 0.66x；四个内核全部满足 1.5x 法则。新跑的
  结果还纠正了已提交基线里的三条陈旧记录。
- **演练场的媒体视图** —— 捕获的 stdout 以 PPM（P6）或 PGM（P5）头
  开始的运行渲染为画布上的图片，以 RIFF/WAVE 头开始的运行得到原生音频
  播放器；检测只看输出格式，其余保持纯文本视图。该回路的 stdin 一半：
  程序输入旁的 **Load file** 把访客自己的图片或音频文件经 stdin 喂给程序
  ——按 76 列折行的 base64 文本，因为 rho 0.1 的 stdin 是文本法则——程序
  用 `std/base64` 解码回去；超过 2 MiB 上限的文件以状态行里的理由拒绝。
  画廊示例 `50-image-from-stdin` 与 `51-audio-from-stdin` 闭合回路。
- **宿主时钟，与架在其上的基准挂具** —— `std/clock` 把两个 `rho_clock`
  extern（`monotonicMs`、`wallEpochMs`，都是 f64 毫秒）包装为类型化值：
  `Instant`（`now`、`atMs`、带精确 f64 反对称法则的 `betweenMs`/
  `sinceMs`/`since`）、`epochMs`/`epochSeconds`、进入 std/time 规范
  `Duration` 的 `toDuration`，以及 `nowRfc3339`/`epochRfc3339`。
  `std/bench` 在该读数上搭建挂具：`bench(name, iters, body)` 回答
  `minMs`/`medianMs`/`totalMs` 加 `nsPerOpMin`/`nsPerOpMedian` 与单行
  `summarize`——只测量，绝不主张计时。`rho run` 默认携带内建 `rho_clock`
  组（`--extern rho_clock=<module.mjs>` 整体替换），`rho run --wasmtime`
   upfront 拒绝读时钟的模块，且只有可达的时钟 extern 才把 `rho_clock`
  放进导入节。
- **SIMD —— 语言的第一个向量能力** —— 新原始类型 `V128`（像 `f64` 一样
  的纯 16 字节值，绝不进堆）：splat 构造器、f32x4 算术族、i32x4 加减乘与
  通道盲的 and/or/xor、带编译期字面量通道的 `f32x4ExtractLane`/
  `f32x4ReplaceLane`，以及对 `Array[f32]`、`Array[i32]` 与 `Bytes` 的
  4 通道窗口加载/存储（热循环另有 `+Unchecked` 拼法）。每个操作降级为一条
  wasm 指令——零运行时调用——一切堆或 JS 边界放置都在编译期大声拒绝。
  宿主在实例化前做能力探测（无 v128 的引擎上 `RhoSimdUnsupported` 自报
  家门）；`std/simd` 单元把全部 28 个操作包装为全函数单行。
- **`std/nn` —— 神经网络单元的训练一半** —— 损失与其梯度成对
  （`mseGrad`、行稳定的 log-sum-exp 形式 `softmaxCrossEntropy`，外加
  `softmaxCrossEntropyGrad`），反向原语与正向操作一一对应（`denseBackward`、
  `conv2dBackward`、`maxpool2x2Backward`），优化器把状态作为值携带
  （`sgdStep`、`sgdMomentumStep`、带偏差修正矩的 `adamStep`；`BadParams`
  错误类覆盖越域超参数）。每个操作分配新鲜输出，绝不触碰实参。
- **`std/audio` —— 音频处理层** —— `Clip` 携带 [-1, 1] 内交错 f32 采样
  加采样率与通道数；`mix`/`mixInto`、`toMono`/`toStereo`、
  `applyGain`/`normalize`、`fadeIn`/`fadeOut`/`applyAdsr`、`rms`/`dbfs`/
  `peak`、线性 `resample`、绝对索引（相位稳定）的 `sine`/`square`/`saw`/
  `triangle` 发生器、`echo` 与 `softClip`，以及桥接 i32 通道的
  `fromWav`/`toWav`。每个函数回答 `AudioErr`（EmptyBuffer、RateMismatch、
  BadParams，按此声明顺序）且绝不 panic。
- **值映射表的复合边界格（rho_abi v5）** —— 结构体逐字段、嵌套包含地作为
  普通 JS 对象跨越；枚举在无载荷时是变体名字符串，有载荷时是
  `{ tag, f0, ... }` 对象；`Option[T]` 是 `T | null`；`Result[T, E]` 是 Ok
  值或携带转换后 Err 载荷的抛出 `RhoError`。携带复合体的导出带
  `rho_abi_alloc_obj(size, tag)`；glue 递归验证每个实参——错调用是指名
  参数与字段路径的 TypeError，绝不陷阱——生成的 .d.ts 拼出接口、判别联合、
  `| null` 与 `@throws` 文档，在 `tsc --strict` 下无 `any` 可编译。嵌套
  Result 与 `Option[Option[T]]` 留在边界之外；extern 保持平标量/缓冲集。
- **`std/nn` —— 行主序 f32 矩阵上的神经网络操作** —— 缓存友好的 i-k-j
  序 matmul（外加逐位相同的分块孪生）、转置、逐元素族、sigmoid、tanh 与
  行稳定 softmax、稠密层、valid 与 same 填充的 k x k conv2d、2x2 最大池，
  以及经 std/random 状态传递流的种子化 xavier/he 初始化。每个可失败调用
  回答 `Result[_, NnErr]`（ShapeMismatch/Empty/BadKernel）。
- **`std/dsp` 与 `std/video` —— 纯 rho 的媒体分析** —— `std/dsp` 是
  Array[f64] 上的音频信号处理：迭代的 radix-2 Cooley-Tukey FFT 及其逆
  （原位）、对称 Hann 窗、幅度谱、直接卷积与 RBJ 音频 EQ biquad。
  `std/video` 解码 y4m 原始视频容器（C420、C420mpeg2 与 Cmono），拷贝每帧
  Y/U/V 平面、计算逐平面平均亮度、以相邻帧对的平均绝对亮度差计分运动；
  接受子集之外的任何东西都在解码之前回答定位的 `Y4mErr`。
- **一等 std 导入，及普遍的无扩展名导入** —— 标准库是名为 `std` 的普通
  依赖（项目自己的 rho.toml 里显式 `[dependencies] std = …` 仍以自带副本
  覆盖）。导入现在无扩展名：候选是导入文件所在目录，然后被点名依赖的根，
  每处先精确路径、后补 `.rho` 的路径——`import "std/json";` 与
  `import "std/json.rho";` 指名同一文件，多个候选都能应答的导入由 E0212
  点名每个答案。编译器自身没有 std 专属代码；CLI 把 std 单元随 dist 输出
  一起发行。
- **网站 playground 拉取访客导入所点名的 std 单元** —— 每个标签被扫描
  std 拼法的导入，每个缺失单元（连同其传递导入）加载进项目的文件映射，
  拉取的单元加入标签条，编译随即可解析。加载失败的单元在其导入语句上方
  是一行可读错误，绝不是崩溃。
- **集合字面量** —— `[a, b, ...]` 构建 `Array[T]`，`{k: v, ...}` 构建
  `Map[K, V]`，`{a, b, ...}` 构建 `Set[T]`，一切表达式位置皆可。元素类型
  有上下文就从上下文来，否则从首元素来；其余必须与之一致（无异类回退）。
  `{}` 是空映射；空集合是 `Set.new()`，单元素集合保留尾随逗号（`{ x, }`）。
  领起语句的 `{` 保持块含义，match 分支体的花括号也仍是块。降级恰是内建
  序列，字面量乘它们所代表的调用享受同一引用计数纪律。
- **内建集合类型名上的构造器糖** —— `Array.new()`、`Map.new()`、
  `Set.new()` 与 `Bytes.new()` 解析到裸拼法所点名的同批零参内建。元素/键/
  值类型来自上下文的期望类型；糖只在接收者不点名局部时适用——遮蔽类型名
  的变量保持原义。
- **推迟初始化** —— `let x: T;` 声明无值绑定。首个普通赋值完成初始化
  ——非 `mut` 绑定恰好一次，`let mut` 任意次——其前的每次读取都是标准
  保守定赋值规则下的编译错误。注解必需，且只有简单具名绑定可推迟。
- **`Bytes.new(n)` 预分配** —— 长度 0、数据区按 `n` 字节定尺寸的新鲜
  缓冲，接下来 `n` 次追加不再重新分配（增长仍翻倍，现在从 `n` 起）。
  低于普通形式 8 字节起步的计数收敛到起步值；预留只显现在峰值内存，不在
  任何 rho 可见表面上。
- **Bytes 元素写** —— `b.set(i, v)` 与 `b[i] = v`（复合形式包含）原位
  覆盖一个字节——边界检查如每次访问，整个 `b[i]` 表达式是陷阱记录位点，
  存值的低八位。Map `set` 落在表已持有的键上如今是记载的法则：条目原位
  更新——槽位保住其键与其迭代顺序中的位置，被替换的值恰好释放一次。
- **Bytes 的逃生舱与 Array 的完全同法** —— `b.setUnchecked(i, v)` 加入
  `b.getUnchecked(i)`：与 `b.set(i, v)` 相同的形状与值法则（i32 存低八
  位），不发射检查，越界在沙箱内未定义，与 Array 对的契约一样记载在案。
- **std 去重集** —— demo 工具与 std 单元一直私自手搓的助手成为已发布
  API，各自的孪生删除：`text.utf8Width` 与 `text.utf8Push`、
  `bytesio.bomSkip` 与 `bytesio.peek`（下标 i 处的字节，越界答 −1——
  bytesio 的无陷阱法则）、已发布的 `hex.digitVal`/`hex.digitChar`，以及
  `text.isAsciiDigit`/`isAsciiHex`/`isAsciiWhitespace`——空白法则刻意是
  四字符的 JSON/词法布局集，不是六字符的 trim 规则。
- **`@play-rho/vite-plugin`：在 vite 应用里直接导入 `.rho` 文件** —— 每个
  `.rho` 导入在构建期以 CLI 所用的同一项目解析编译，wasm 二进制作为构建
  资产发行，导入解析为导入时一次性实例化的生成 ES 模块 glue。
  `extern` 声明的宿主函数来自一次性配置的模块
  （`rhoPlugin({ externs: "./src/rho-env" })`）；声明 extern 而无该配置的
  模块是点名该对的构建错误。每个 `.rho` 源旁写出一个 `.d.ts`，因此
  `import { twice } from "./app.rho"` 无需编辑器插件即可通过类型检查；
  编译错误以带文件、span 与插入符片段的 vite 错误浮出。
- **vite 插件发行浏览器 E2E 套件** —— fixture 的 `vite build` 经 HTTP
  伺服，由无头 Chrome 驱动；没有浏览器时可见地跳过。
- **索引糖与标签** —— `a[i]` 读、`a[i] = v` 写 `Array` 与 `Bytes`（复合
  赋值包含），整个索引表达式是陷阱记录位点；循环前的标签（`outer: while
  ...`）让 `break outer;` / `continue outer;` 从内部任意深度命中它（函数
  作用域、在外围循环间唯一、绝不跨闭包边界）；`for i, v in items` 在元素
  之旁绑定其 0 起位置为新鲜不可变 `i32`。
- **std 补全** —— 两种整数宽度的回绕与饱和 add/sub/mul、有序数组上的
  二分查找、text 的 `indexOfFrom` 与 `count`、带 ulp 上界 `expm1` 的双曲
  族，以及架在整数有效数位上的精确 `fmod`。
- **项目清单中的路径依赖** —— `[dependencies]` 以裸相对路径点名内嵌
  项目，导入的首段经其路由，恰一定律在歧义时点名两个候选，裸名导入绝不
  伸进依赖。每个项目的表只路由自己的文件，依赖带自己的清单嵌套，图由
  构造即无环；`rho package` 把用到的依赖源镜像到项目相对路径并携带每个
  被触达依赖的清单，归档解开即是一个可重建的项目。语言服务器以同法解析
  依赖导入，定义、悬停与诊断跨界而行（漂移测试把服务器的严格清单扫描器
  钉在 CLI 加载器上）。只有路径依赖——没有注册表、没有 git 解析、没有
  lockfile、没有版本。
- **`extern` 声明收下导出所收的富边界集** —— `string`、`Bytes` 与
  `Array[byte]` 作为一条 wasm i32 跨越导入——堆对象指针，长度在 +12 的
  对象头里。富参数是 BORROW（事后由模块自己的 RC 释放）；富结果是指宿主
  先调用模块导出的 `rho_abi_alloc(len, kind)` 分配的指针；零是分配失败
  报告（调用点检查富结果的 0 并以新的 kind-6 陷阱记录点名调用点）。
  导出与 extern 经一张共享边界表接受恰好相同的集合，两个表面无法漂移；
  `rho_abi` 节也记载导入表面，ABI 版本升至 4。web glue 包装富 extern：
  富参数到达时已解码，富结果可以是包装器分配的 JS 字符串/`Uint8Array`
  ——或 null，它以 0 跨越并陷阱——其余任何东西都抛点名导入的
  `TypeError`。
- **`@play-rho/cli` 的已声明 npm 表面（发布之前）** —— 包长出带两个子
  路径的 `exports` 映射：`@play-rho/cli/glue`（glue 与声明生成器：
  `generateGlue`、带其选项/结果类型的 `generateGlueDeclarations`）与
  `@play-rho/cli/manifest`（项目加载器：`loadManifest`、`entryPath`、
  `loadDependencyScopes`、清单类型与 `ManifestError`）。CLI 本身保持为
  bin 而非库入口（包根刻意不声明）。
- **glue 导入侧的类型拼法住在一处** —— `rhoValueTsType` 收一个
  `"glue-import"` 风味，把 `| null` 并进富结果，参数与标量照旧拼；CLI
  导出的 `generateGlueDeclarations` 与 vite 插件自己的 `RhoImports` 接口
  都经它路由。
- **`walkDeclarableMethods` 长出可选的 `{ includeMain: true }`** ——
  `rho_abi` 节记载模块的 `main` 入口（无参数；结果限 `i32`、`i64` 与
  unit），模块对象暴露 `main` 的风味可从该节声明它。raw 风味的默认
  不变。
- **模块×WASI 的故事端到端证明并文档化** —— spec/overview.md 长出
  "7. Modules and WASI"（模块导出什么、导入什么、浏览器配方、原生配方、
  库作者指引），由 `tools/wasi-interop.mjs` 经真实 CLI 一气钉住：形状、
  两条 wasmtime 路径、node:wasi、带泄漏检查的宿主调用导出、extern
  拒绝/往返法则，以及逐字节重建的 `rho package` 归档。
- **网站停止链接 markdown 源** —— 语言概览与更新日志长成真实页面
  （`spec/`、`changelog/`——更新日志在构建期从 `CHANGELOG.md` 渲染，因此
  不可能漂移），README 的安全契约移植到 spec 页，着陆页安装卡教授 npm
  流程。新的 DOM 断言套件把导航一致性、两套配色的 4.5:1 文案对比度、
  手机宽度溢出与 markdown 源链接禁令关进门槛。
- **`rho doc [<file>] [--builtins] [--out <file>]`** —— 把文件或项目的
  公共 API 渲染为确定性 markdown，声明的 `///` 注释行作为其描述；
  `--builtins` 从语言服务器补全与 hover 读取的同一纯数据表记载内建类型的
  方法，文档与编辑器由构造一致。每个 std 单元如今都以 `///` 说话。
- **函数重载** —— 同一模块内同名的自由函数按实参数、再按精确参数类型
  解析，未带后缀的数字、集合字面量与裸 `None` 按候选重新推断。成员只为
  wasm `name` 节混编；边界各是一条指名诊断：泛型函数、extern 与 impl
  方法绝不加入集合，相同签名是重定义，裸重载名拒绝挑成员，`pub` 重载是
  记载的 0.1.x 边界（导出 ABI、`.d.ts` glue 与 `rho doc` 每名只携带一条
  签名）——重载请用私有助手。
- **展示面教新拼法** —— 每个 std 单元、std 测试驱动、示例与 demo 程序
  以集合字面量搭建定表、以 `Array.new()`/`Map.new()`/`Set.new()`/
  `Bytes.new()` 糖构造（360 个调用点）；迁移是守字节法的（重命名编译为
  逐字节相同的模块）。
- **编辑器说集合语法的话** —— 内建集合类型点号后的补全提供 `.new()`
  构造器（遵守遮蔽法则），映射与集合字面量模板坐在类型名旁，字面量诊断
  保持 span，推迟绑定的 hover 会说明该位置之前没有初始化赋值。
- **代码生成收拢归因的最后几根杠杆，结果与金样逐位相同** —— 新的
  LCG 识别 pass 把计数填充循环的回绕 `i32` 递推改写为由环形常量推进的
  4x 组；const-init 计数拼法加入归纳识别器，于是每个 for 循环都强度
  削减、range 循环都消去边界检查；zip 合取在任一接收者上消去前置步检查。
  强度削减封闭两个健全性破洞，其一在 master 上误编译：`continue` 复制的
  步进曾使地址寄存器失步，内层循环认领的提升位点曾让外层寄存器在指针字
  存在之前读它。
- **编译器暴露编辑器说话所需的两条查询** —— `CheckResult.flow` 回答推迟
  绑定任一记录位置的定赋值状态，`CheckResult.overloads` 按声明顺序携带每
  个重载集的成员签名；hover、补全详情与从集合任一成员发起的重命名（它
  移动整个集合）都消费这两条。
- **std 的检查算术模块成为记载的 API** —— `std/checked.rho` 的全部 22
  个函数都是 `pub`，`rho doc std/checked.rho` 列出模块一直装着的
  回绕/饱和/检查三族。
- **示例终于跑起标准库** —— 头三个 `import` std 的程序：传输校验和
  （纯文本信道上的 base64 + CRC-32）、钟摆笔记，以及写成 WAV 文件再读回
  的正弦音。网站的示例页长出标准库组，卡片在浏览器里作为多文件项目
  编译。
- **标准库展示长到诚实覆盖** —— 打印队列（deque + pqueue，FIFO 平局
  决胜）、种子飞镖估 pi 并重放种子、俱乐部排行榜（omap + 稳定 sortBy，
  平局保持名册顺序）、天气表（RFC 4180 CSV → JSON），以及
  examples/projects/odds——一个完整 rho 项目，其彩票赔率经 std/bigint
  的幅值精确算出 C(67, 33)。
- **分配器的小对象足迹下降** —— 256 B 以下的尺寸分类以 8 与 16 字节
  步进，不再只有 2 的幂，21 字符字符串落进 24 字节块而非 64 字节块；
  存活字符串调查的峰值内存下降 29-34%。这次改动也暴露并修好一个潜伏的容量字
  bug：`rho_str_concat_n` 的 ASCII 旗标累加器被初始化为裸 1，每个全标量
  插值都把 `total | 1` 存进容量字——2 的幂分类遮住了它，细分类把它
  分辨出来。
- **网站长大** —— 示例页发行真实的英文兜底文案（守卫测试在任何可翻译
  元素的兜底漂移时让构建失败），指南长出四节（枚举、元组、多文件合编为
  一程序、测试文件约定），独立成档的 `chrome.js` 加入主题切换、移动导航
  抽屉与站内搜索（`Ctrl/⌘+K`，架在构建期索引上）。
- **签名帮助** —— 在调用实参列表内输入时显示被调用者的签名并高亮活动
  参数，语言服务器、VS Code 扩展与 playground 三处皆然。重载每成员一条
  地列出、 arity 合适者居首；模块限定被调用者与方法调用也解析，接收者从
  参数槽里藏起，与书写实参对齐。
- **自动导入补全** —— 不在作用域内但在其他项目文件中 pub 的标识符以
  限定拼法补全，`import "x.rho";` 行作为附加文本编辑随行（对已导入文件与
  一切在作用域内的名字去重）。新的排名层级把这些放在局部与文件声明之下、
  关键字之上。
- **编辑器不再每次击键都重新分析** —— VS Code 客户端按文件在去抖窗口内
  合并变更（`rho.lsp.changeDebounceMs`，默认 200，任何请求前冲刷），服务
  器丢弃被取代的分析而不是发布它。增量文本同步经测量后被拒绝。
- **重命名与引用跨项目** —— 反向导入索引找出导入打开文件的那些文件，
  重命名导出条目经一次 workspace 编辑更新其导入者，references 列出反向
  位点，workspace 符号搜索覆盖未被任何编辑器打开的已索引文件。code
  action 与重命名共享一条 workspace 编辑应用路径，它现在也接受
  `documentChanges`。
- **导入文档链接与折叠范围** —— `import "x.rho"` 行是文档链接（清单依赖
  路径已解析），服务器为函数、结构体与 impl 体报告折叠范围。客户端如实
  声明片段支持。
- **`std/image` —— 纯 rho 的 PNG 与 PPM 图像** —— `decodePng` 读位深 8
  的灰度、灰+alpha、RGB、RGBA 与调色板，去滤全部五种 PNG 滤波类型，验证
  每块的 CRC-32 并经 `std/inflate` 解压 IDAT；`encodePng` 写镜像一侧，
  zlib 用存储块（此刻标准库里还没有压缩器）；`readPpm`/`writePpm` 与
  经典工具互通。像素操作——`toGray`、`resizeBilinear`、`crop`、`flipH`、
  `flipV`、`convolve3x3`——分配新鲜返回且绝不变异实参，每个 `ImageErr`
  变体点名失败并携带发现处的字节偏移。
- **长时宿主的可靠性契约** —— 实例契约按陷阱类钉住：每个陷阱都恰好以
  填好记录种类与操作数的 `WebAssembly.RuntimeError` 逃逸；记录跨干净调用
  保持 pending；被陷阱调用的堆对象滞留（每对象恰 +1）；实例对干净调用
  可复用——可复用、绝非崭新。宿主驱动的 soak 以分配churn驱动 30,000 次
  导出调用并以零存活对象结束（`RHO_SOAK_LONG=1` 放大到 2,000,000）；
  种子化边界 fuzzer 经 glue 锤击每个导出——畸形输入总以点名第一个畸形
  参数的 `TypeError` 逃逸，绝不 wasm 陷阱。README 长出"Safety, stated
  precisely"一节，把经测试的保证与诚实的边缘分开。
- **`char` 跨越导出边界，缓冲可以零拷贝视图跨越** —— `char` 参数或结果
  乘其 Unicode 标量值占据的 wasm i32，并在 `rho_abi` 节里以自己的名字读
  回，默认映射为码点数字，带按导出配置映射为单字符字符串的选项（字符串
  参数必须恰好持有一个码点；标量范围之外的结果读作 U+FFFD）。
- **web glue 的缓冲长出按值视图模式** —— 在清单新 `[web]` 节按导出配置
  （`[web.views]`，`true` 收下导出的每个缓冲值，或以 `arg0`、`result` 为
  键的表；`[web.chars]` 拼 `export = "string"`）。视图模式的缓冲结果不拷
  出也不释放：它以模块内存中结果对象载荷区域上的真实类型化数组返回，宿主
  以 glue 新的 `release(view)` 释放对象——从不调用就泄漏，拷贝或双重释放
  是 `TypeError`。视图在可能增长内存的调用之前有效（增长使其脱离）。视图
  模式的缓冲参数恰在模块内存中分配一次，调用之后模块就拥有它。
- **边界的验证表放宽到完整的既述规则集** —— `char` 实参必须是 Unicode
  标量值，`Array[byte]` 实参按元素数有界，架在已脱离 `ArrayBuffer` 上的
  `Uint8Array` 当场以点名参数的 `TypeError` 拒绝。
- **修好一个视图模式揪出的已发行富边界 bug** —— `rho_abi_alloc(len, 3)`
  按字节为 `Array[byte]` 参数的数据缓冲定尺寸，而模块自己的数组法则按
  4 字节槽 stride 读写元素——第二个元素之后的每次元素访问都走过缓冲。
  分配器现在遵循该类自己的形状，glue 把参数字节散布进槽位、从槽位收集
  结果字节，`Array[byte]` 内核双向跨越真实字节。
- **playground 调用导出** —— 编译成功后，导出面板列出每个导出的
  `pub fn`：精确签名、每个标量参数一个输入、一枚在运行 worker 里以与
  程序相同时限调用它的 Run 按钮。每次调用都从同一批字节实例化新鲜模块
  （陷阱后复用不健全），重复调用得到同一答案；结果以 JavaScript 术语
  渲染，陷阱打印与程序路径相同的定位消息。面板的决策住在
  `@play-rho/playground`，旁有 wasm 节读取器与 `.wasm` 下载助手。
- **字符串与字符字面量的 Unicode 转义** —— `\uXXXX`（恰好四位十六进制，
  BMP）与 `\u{...}`（一至六位十六进制，全范围）。转义必须指名 Unicode
  标量值：代理半区与 U+10FFFF 之上的一切都是编译错误，span 覆盖转义扫到
  之处，紧挨着畸形形状。两种形式在插值与字符字面量中都可用。
- **字符串与字节互换** —— `string.from_bytes(b)` 把 `Bytes` 缓冲按
  UTF-8 解码并回答 `Option[string]`（除非良构 RFC 3629 否则 None）；
  `string.from_bytes_lossy(b)` 总是构建字符串，按 MAXIMAL 病态子序列
  各替换一次 U+FFFD（WHATWG / Unicode 建议实践）；`s.intoBytes()` 把字符
  串字节移动进恰好长度的新鲜 `Bytes` 并消费该字符串。三者都消费输入。
- **转换表补齐** —— `byte as f32` 与 `byte as f64` 有了定义，乘无符号
  wasm 转换，byte 255 落在 255.0——绝不是有符号转换会产出的 -1.0。数值
  转换矩阵如今在 i32/i64/f32/f64/byte 上完备。
- **浮点值长出四个分类方法** —— `isNaN`、`isInfinite`、`is_finite` 与
  `is_normal`，按 IEEE 类别回答 bool：`isNaN` 就是 `f != f`，无穷不是
  normal（与 Rust 的 `is_normal` 一致）。
- **i32 与 i64 长出五个检查算术方法** —— `checked_add(y)`、
  `checked_sub(y)`、`checked_mul(y)`、`checked_div(y)`、`checked_rem(y)`
  ——各答 `Option[T]`：装得下时 Some 数学结果，溢出时 None。角落处的边界
  法则：两种宽度下 MIN * -1 都是乘法溢出；除法对零除数与 MIN / -1 都答
  None；取余只对零除数答 None——MIN % -1 在此定义为 0，恰是 wasm
  `rem_s` 指令的回答。
- **带源位置的边界检查元素访问** —— 每个 `array.get`、`array.set`、
  `bytes.get` 与 `array.pop` 都按无符号比较索引与长度，转入冷陷阱路径：
  写入陷阱记录（kind、index、length、源偏移、源名）后陷阱；不涉导入，
  记录在每个引擎上都幸存。`rho run` 捕获产生的 RuntimeError 并打印
  `error: index 12 out of bounds (length 3) at demo.rho:6:10`；
  `getUnchecked`/`setUnchecked` 显式退出，一个新的排除 pass 把可证明在界
  的位点改名到 unchecked 助手（for 循环、快照长度）——但仅当函数体可证明
  既不捕获接收者也不调用任何可能变异它的东西。
- **计数证明之下的区间式边界检查消除** —— 计数形状拒绝的循环改走对循环
  整数状态的健全区间分析：符号线性形、归纳识别、来自快照或构建循环的
  接收者长度，以及要求精确代数的改名门——任何捕获、分配、字段存储或用户
  调用都拒绝整个循环。fir 改名它的两个热点位点，luma 全部四个；该 pass
  还加固了计数证明自己的别名处理：构建与读取之间的外部调用真的杀死构建
  法则（之前被静默消去）。
- **每个运行期失败都携带 rho 位置** —— kind 3，整数除法故障（除数 0 与
  MIN / -1 溢出，记录里有操作数与除法位点）；kind 4，调用深度溢出（默认
  上限 5000；rho.toml 里 `depth-limit = 0` 关掉检查；由 `main` 与每个
  导出在入口重置，被陷阱的运行无法毒化重入）；kind 5，断言失败——
  `assert(cond, msg)`、`debug_assert(cond, msg)`（仅在 EmitOptions.debug
  下编译）与 `unreachable(msg)` 填记录的消息字（非字面量消息被拒）。CLI
  从导出内存打印每一条；`rho run --wasmtime` 之下陷入陷阱的程序打印
  wasmtime 自己的崩溃报告（记载的差异）。
- **浮点在指令层是一等公民** —— f64 与 f32 长出十三条单 wasm 指令方法
  ——`sqrt`、`abs`、`floor`、`ceil`、`trunc`、`nearest`（逢偶取整）、
  `min`、`max`、`copysign`——wasm 法则逐位钉死（`min`/`max` 传播 NaN 并
  按符号排序零）。位重解释无损跨越浮点/整数边界：`x.toBits()` 与
  `f64_from_bits`/`f32_from_bits` 内建精确往返。除以常数的整数除法与
  取余降级为乘高 + 移位；除数 0 保留陷阱除法，i32 的 MIN / -1 陷阱
  保留。
- **match 穷尽性跨分支的嵌套模式联合判定** —— 变体被覆盖当某个无守卫
  分支命中它且每个载荷列被联合覆盖，于是带互补 `Inner` 载荷的两臂与
  `Outer.Z` 并列即为穷尽（逐臂测试曾要求一个模式覆盖全类型）。结构体
  被匹配值的 match 走同一机制。守卫、范围与浮点字面量绝不贡献，对抗形状
  上递归预算回答"未证明"。
- **可被宿主调用的模块** —— 根模块的 `pub fn` 以其自己的名字编译为 wasm
  导出，签名编译期检查，导出函数与 `main` 一并给死代码行走扎根。
  EmitOptions 塑造模块：缺内存报告默认走 kind-2 陷阱记录，或走可选
  `rho.oom` 钩子；初始/最大页数与固定尺寸模式随行。无条件的 `rho.oom`
  导入退役：既不打印也不读取的模块什么都不导入。每个模块携带标准 `name`
  自定义节与 rho 的 `rho_abi` 节。
- **extern 声明：模块导入的宿主函数** —— `extern "env" fn now() -> f64;`
  声明一个；检查器按边界标量集验证它；`pub extern` 是指名错误，泛型
  extern 被拒。发射器为每个可达 extern 追加一条导入——未被调用的 extern
  不贡献导入，只有死 extern 的模块仍以空导入对象加载。
  `instantiateRho`/`wasiImports` 接受合并在内建 shim 之前的 HostImports
  对象；多文件展平器改名被导入模块的 extern 而不是丢弃它们；extern 程序
  上的 `rho run`/`rho test` 以点名缺失 `(module, field)` 对的干净消息
  失败。
- **ABI 版本有了消费者** —— `instantiateRho` 读取 `rho_abi` 节，以点名
  双方版本的 `RhoAbiMismatch` 在实例化之前拒绝不同版本；没有该节的模块
  仍加载，`readRhoAbiVersion` 为长出 glue 的宿主导出。
- **经 rho.toml 与旗标的构建选项** —— rho.toml 长出可选 `[build]` 表
  （`oom`、`initial-pages`、`max-pages`、`fixed-memory`、`module-name`），
  同样的选项以旗标形式存在于 build/run/test/package 上，各覆盖清单；有效
  上限低于初始尺寸时预先拒绝。oom-hook 模块在编译之前拒绝在
  `--wasmtime` 下运行。
- **`rho run` 惰性读 stdin、逐字节写 stdout** —— 拉式读取器按需供给
  fd_read 块，保持管道打开的生产者不再阻塞读一行就退出的程序；字节模式
  WASI shim 原样发送 fd_write 字节，无效 UTF-8 与二进制输出不再被腐蚀成
  U+FFFD；`rho build`/`rho check` 接受 `--diagnostics json`（stdout 上
  稳定的 JSON 数组，人类诊断留在 stderr）。
- **标准库开端：五个可导入的 rho 单元** —— `sort`（稳定归并排序、
  lower/upper bound、dedup、reverse、fill、copy）、`text`（split/join/
  trim/replace/search、填充、ASCII 大小写映射）、`hash`（FNV-1a 32/64、
  CRC-32）、`parse`（i32/i64 进制 10/16，错误位置精确；f64 解析对宿主逐位
  精确）、`math`（带区间归约的 sqrt/exp/ln/log/pow/trig，反三角族逐位
  精确）。不调用只导入给模块增加不足 200 字节。
- **再八个 std 单元，73 个公共函数** —— `bytesio`（`Bytes` 上的带端序
  类型读写，调用方携带游标）、`bits`（MSB 与 LSB 先行的位读写器）、
  `deque`、`pqueue`（比较闭包上的二叉最小堆；等键的顺序记载为未指定）、
  `bitset`、`fmt`（宽度、精度、对齐、符号、进制——f64 定点输出对 Node
  `toFixed` 逐位精确）、`base64`/`hex`（RFC 4648 向量，严格解码钉住每次
  拒绝的位置）。rho 0.1 的结构体方法不能变异 `self`，所以类游标 API 显式
  携带位置——该模式记载在单元头里。
- **`json`、`csv` 与 `ini` 成为标准库单元** —— 三个 demo 引擎迁入
  `std/`，带调用每个公共函数的 API 驱动；demo 程序缩为单元之上的 CLI
  壳。
- **std 长出文本比较与校验、两个哈希、随机数与 bigint** —— `text` 长出
  `compare`（码点序——正确地把星面码点排在被 UTF-16 比较排错的 U+E000
  之上）与 `isValidUtf8`（RFC 3629 完整）；`hash` 长出 Adler-32 与规范
  XXH64；`random` 是新单元（splitmix64 播种的 xoshiro256**、精确的 53 位
  [0,1) 浮点、Lemire 无偏有界整数）；`bigint` 从 std/fmt 的私有 30 位 limb
  引擎中析出。每个 std 单元的头以 `// version:` 行收尾，由测试强制。
- **增量 UTF-8、CRC-64、SipHash-2-4 与有序映射** —— `text` 长出面向流状
  输入的 `Utf8Feed` 状态机（push 累积完整码点，首个 RFC 3629 违例是定位
  在违规序列首字节的错误）；`hash` 长出 CRC-64（ECMA-182）与普通
  SipHash-2-4（对官方参考向量钉死）；`omap` 是新单元：O(log n) 查找的
  有序映射，upsert 原位替换，插入新键与移除时快照，按构造时存入的严格弱
  序闭包排序。
- **std 长出压缩、音频、时间与属性测试** —— `inflate`（完整 DEFLATE
  解压，带严格 zlib 与 gzip 包装；存储块压缩器供往返，记载为尺寸竞争力
  而已）；`wav`（严格 PCM 读与规范写，8/16/24/32 位、1..8 通道，i32 归一
  采样双向精确）；`time`（带检查与饱和算术的 `Duration`、对全部 i64 天数
  精确的民用日期时间转换、双向严格 RFC 3339）；`props`（带收缩的种子化
  生成器，检查运行器把首个失败案例收缩到最小）。`text`（1.0.0 → 1.1.0）
  长出 UTF-16 码元输出与严格 UTF-16 回读，以及双向 Latin-1，越界码点在其
  字符下标处报错——绝不静默腐蚀。
- **可调用模块表面的可靠性与契约测试** —— 十九个测试钉住生产契约：无需
  宿主的模块什么都不导入并以空导入对象实例化；同一模块的两个实例保有
  各自的堆与全局；约 250 次标量导出调用逐位匹配 JS 镜像；六次越界调用
  恰好抛出带可读回 kind-1 记录的 RuntimeError；200k 迭代的堆churn soak
  把内存保持在一页；三次构建两次逐字节相同。
- **模块表面契约在 Chrome 里运行** —— 浏览器契约套件驱动无头 Chrome：
  每个边界标量的 60 次导出调用返回精确的 JS 镜像值（浮点以 IEEE-754 位
  模式跨越 JSON 桥，NaN、-0.0 与次正规保持精确），越界导出调用恰好抛出
  其 kind-1 陷阱记录与 Node 引擎对同批字节所写记录深等的
  RuntimeError，同一页内两个实例保有独立堆。Firefox 与 Safari 在该挂具
  范围之外，文件里如实说明。
- **导出限制诊断的契约就此钉住** —— 全部五条导出限制诊断保有消息、
  代码与 span，外加两条闭包移动赋值错误与检查顺序法则；两条 OOM 邻接的
  可靠性契约（非 main 导出调用内的 OOM 中止在陷阱后留有可读的 kind-2
  记录；以空导入对象同步实例化——AudioWorklet 路径——可行）；检查器诊断
  span 以七条代表钉子按住违规 token；LSP 位置钉为 UTF-16 码元偏移。
- **带锁定基线的性能实验室** —— 四个内核（mandel、fir、luma、fnv）以
  同一算法实现三次（rho、Rust 到 wasm32-unknown-unknown、JavaScript），
  校验和在全部三个实现间逐位一致；`lab/run.mjs` 在 V8 与 wasmtime 上测
  best-of-5，把编译/实例化/首调用启动、模块字节与内存增长记入
  `lab/results/baseline.json`；`tools/lab.test.mjs` 重跑小内核并把模块
  尺寸守在基线 x 1.25。
- **fuzz 挂具生成整门语言，格式化 oracle 运行程序** —— 语法生成器覆盖
  它从未产出过的每个表面（各臂种俱全的载荷枚举 match、泛型、weak、Bytes
  循环法则、捕获堆值的闭包、转换法则、`?` 链、带确定性宿主的 extern）；
  格式化 oracle 把格式化后的文本编译运行，必须与原件的 stdout、返回值与
  存活对象数一致。
- **claimcheck 探针套件随它守卫的表面一起生长** —— TRAP 期望模式、越界
  哨兵、内联探针，以及对真实 JS 宿主导入运行程序的 EXTERN-RUN 模式。
- **编辑器呈现浮点、解码运行期失败** —— f64/f32 接收者点号后的补全列出
  十三个方法与 `toBits`；悬浮浮点方法或 `from_bits` 调用显示精确签名；
  playground 与网站解码陷阱记录而不是打印引擎的裸 `unreachable`——越界
  下标与长度连同解析到行：列的失败位点、被拒分配尺寸、除法故障除数、
  深度上限，以及带消息的断言失败。
- **`examples/25-word-frequency.rho` 加入展示** —— 走文本、经 `Option`
  匹配把词数进 `Map`、再经 `Cmp` impl 插入排序结构体数组的真实程序。网站
  中文文案经母语审读修好三处流畅度。
- **`std/test` 以记录型测试套件加入库** —— `Suite` 值贯穿各检查，每个
  检查把失败行追加进套件的共享数组，一次程序运行数尽所有失败而不是在
  第一次就陷阱。每种检查的失败消息逐字符钉死；`eqF64` 拼出 IEEE 相等
  法则（`==` 加双方皆 NaN）；`ulpDiff64`/`approxF64` 给出带 `absTol` 近零
  逃生口的符号-幅值 ulp 度量。套件以 `exitCode(s)` 收尾，`main` 的结果即
  进程退出状态。
- **`std/fmt` 长出指数浮点形式** —— `f64Exp` 在全双精度范围上逐位打印
  Node 的 `Number.prototype.toExponential`：十进制指数经 bignum 比较精确
  求得、数字带定点形的远离零平局、顶部进位把指数推上去、Node 的指数
  拼法，以及定点形的符号法则。
- **`std/sort` 长出两个集合役马** —— `retain(a, keep)` 原位紧缩（稳定，
  与 `sortBy` 完全一致；拷贝出的数组值按记载的集合别名法则共享紧缩），
  `concat(a, b)` 追加进新数组、双输入原封不动，`slice(a, start, end)` 按
  `text.substring` 的同款边界法则拷贝收敛子区间。单元版本升至 1.1.0
  （fmt 同升）。
- **模块×WASI 故事的 std 侧在每个腿上钉住** —— 一个导入 `std/json` 的
  程序的同一批字节四种方式运行（两条 wasmtime 路径、node:wasi、浏览器
  shim），stdout 与退出状态相同；诚实的拒绝钉住（`--oom-hook` 构建在
  裸 wasmtime 下无法加载，点名 `rho.oom`）；vite 插件的 `stdRoot` 模式
  也在 dev-server 路径上钉住。
- **基准数字一条命令、一条数据路** —— `pnpm bench` 写
  `lab/results/baseline.json`、留一份带日期副本、刷新预构建 Rust 模块；
  网站构建对实验室内核注册表验证已提交文件（陈旧基线使构建失败）并渲染
  它；着陆页的实验室表由它生成（手编行与手写日期消失），新 `/bench` 页
  渲染全份记录，每个数字携带其测量日期。
- **错误管线三糖：变体即函数、带 From 转换的 `?`、轻闭包** —— 单载荷
  枚举变体拼在期望 fn 类型 `(P) -> Enum` 之处即是构造器（多载荷变体以
  指名的 E0205 话音拒绝）；`impl From[E] for F { fn from(e: E) -> F { ... } }`
  在每个操作数错误类型异于外围函数的 `expr?` 处被征询——降级器在提前返回
  路径上恰好插入一次 `from` 调用（impl 头自己的法则是新 E0219 家族；
  `trait From` 保留）；轻闭包 `fn(a, b) => expr` 从期望 fn 类型拿参数类型
  与返回类型，没有时以诚实之墙拒绝（E0207；元数不合 E0208）。
- **`showcase/imgkit` —— 分层矢量设计程序，第二个展示** —— 七个模块约
  3,300 行 rho：声明式场景 DSL（每个拒绝都是定位的 `SceneErr`——短理由、
  1 起行号、字符偏移）、std/geom Mat2d 之上的形状/层文档模型、经 std/geom
  自己的填充机制栅格化每个形状再按精确整数 alpha 模型 source-over 混合的
  合成器、线性渐变，以及其 `d` 串经 std/svg 自己的解析器解析回画师栅格化
  的精确设备点的 SVG 孪生发射器——逐字节相同的交叉渲染。该套件以其命名
  的法则：同场景 → 同 PNG 字节（整条管线不读时钟、不走映射），由渲染
  两遍编码两遍的重放活体钉住。着陆页在构建期把四张设计嵌为 data URI
  （未展开的标记使构建失败）。
- **mathpaper 排版器击中的 std 工效缺口成为真实的 std 表面** —— 它击中的
  两处缺口（字符型 text 谓词、定点发射器）正是紧随其后的 std 工作。
- **std/text 的字符谓词收 `char`**（text 1.4.0 → 1.5.0，破坏性——签名
  变更按 0.x 法则乘 minor，尚无已发布之物）—— `isAsciiDigit`、
  `isAsciiHex` 与 `isAsciiWhitespace` 现在收字符本身，此前收 `i32` 码点；
  `isAsciiAlpha` 加入。字节层扫描器在解释点以 `c as byte as char` 转换
  其窥视字节：拼作 -1 的 EOF 乘低 8 位落到 U+00FF，不属于任何接受集，每条
  记载的答案在转换后幸存。
- **std/fmt.fixed(v, decimals)**（fmt 1.1.0 → 1.2.0，加法）—— 小数点后
  恰好 `decimals` 位，远离零平局，对 toFixed 逐位精确，带定点路径刻意
  缺失的那条法则——THE SNAP：舍入后幅值为零的值丢掉负号，-0.001 在 2 位
  小数处是 "0.00"，绝不是 "-0.00"。不搭 Spec；`fmt.f64` 本身不动（它的
  "-0.00" 拼法就是 toFixed 的）。
- **结构体字面量中的字段 punning** —— `P { x, y }` 成为语言形式：裸
  标识符字段意为 `field: field`，字段名绑到作用域内同名值。punning 在
  名字自己的 span 处脱糖为长手——没有新所有权语义——唯一的诊断扩展是
  既非结构体字段也非作用域内绑定的裸标识符（一条指名错误取代长手对）。
  书写形式被保留（punned 打印 punned，长手不归一）；结构体模式保持自己
  的简写。
- **集合工效：内建 Array 相等、八个 Array 方法、std/arrays 与
  std/iter** —— 内建结构相等（`==`/`!=`）如今对 `Array[T]`、`[T; N]` 与
  `Bytes` 回答，乘元组比较自己的元素法则（长度不等即假；字符串按内容、
  Bytes 按字节、嵌套数组与元组递归；结构体/枚举元素编译期拒绝，乘元组
  措辞）。Array 方法表面长出 `insert(at, v)`、`removeAt(at)` -> T、
  `contains(v)`/`indexOf(v)`、`first()`/`last()` -> Option[T]、`clear()`
  与 `truncate(n)`（收敛，绝不陷阱）。std 侧：std/arrays 1.0.0
  （concat/slice/copyOf 自 std/sort 1.2.0 → 1.3.0 迁出，三条 `sort.`
  拼法保留为转交别名，另加 `repeat`、钉死步进法则的 `range`——步 0 答
  空、端点排除——与 `joinChars`），std/iter 1.0.0（Array[T] 上的急切
  组合器：map/filter/fold、三个具体求和、带首同法则的 maxBy/minBy、
  收敛的 take/drop、reverse、forEach；没有惰性迭代器——单元头自己写明
  每组合器一分配的法则）。
- **`rho: Check Project` 与 `rho: Format Project` —— 任务类型里一直收
  却没有命令入口的两个子命令** —— `rho` 任务类型从来就收 `check` 和
  `fmt`，与 `build`/`test`/`run` 并列，但命令面板只提供了五个中的三个：
  入口现在与 CLI 一一对应，每个都在焦点文档所属的文件夹里运行最匹配的
  任务（能回溯到 manifest 就项目级，否则落到焦点文件——`check` 和
  `build` 接受文件实参，`fmt` 在无焦点文件时按 `rho test` 的搜索方式扫
  整个文件夹）。状态栏的工具链菜单在原有三项旁边带上这两个新项，另有
  一条 `rho: Troubleshoot Toolchain` 命令直接报告 CLI 探针——健康时给
  出版本，失败时给出安装命令与 `rho.cli.path` 设置两条修复路（与状态栏
  警告态的对话框相同，现在从面板也能到达）。五个任务命令背后是一条共
  享的缓存探针（按 `rho.cli.path` 键控，健康答案按状态栏的 10 分钟周期
  复用，失败答案复用 5 秒），命令点击从状态栏已有的图景作答，连点的爆
  发也掀不起探针风暴。钉住：扩展套件双向核对注册命令集与 manifest，
  manifest 测试钉住 category/title 拼写，`test/tasks.test.mjs` 在真实
  文件夹与真实缺失的二进制上驱动两条新命令与这道闸，`test/
  toolchain.test.mjs` 用带追踪的包装脚本钉住缓存。
- **`83-word-census.rho` —— 惰性视图上的词频普查** ——
  惰性组合器为之而生的文本分析管线：一个急切构建的词元数组（极大
  ASCII 字母段），随后每个问题一条融合的 `.filter(...)`/`lazyMap(...)`
  链——词数、字母开销、罕词占比、`first()` 找出页面里的十二字母
  领头词、`take(3).join(" ")` 汇出前缀扫描——丢掉大半页面的过滤器
  从不把丢弃的内容物化，任何地方都不存在中间数组。
  `tests/examples/functions.test.rho` 的钉逐行核住打印出的普查，并在
  一个小语料上钉住视图自身法则（`take` 界定的是过滤器的幸存者，
  `count` 不经 collect 直接作答）。
- **`84-load-report.rho` —— 借用视图上的分页与窗口** ——
  一条 50 小时的需求曲线，多角度读取、从不复制：一个根视图
  （`data[0..n]`），定长页面从它再切片（最后一页天然短，空区间读作
  空视图），每页经由借用 `Slice[f64]` 参数读取，最佳六小时窗口是一次
  再切片的遍历——从不构建窗口数组。
  `tests/examples/structs.test.rho` 的钉核住全部七行页面、最佳窗口与
  无复制法则（借用均值与对同一些槽位的手工求和一致）。
- **`85-route-ledger.rho` —— 一次调用完成的计数读取** ——
  经 `Map.getOr` 汇总的服务请求日志：hits 与毫秒表按计数惯用法生长
  （`hits.set(route, hits.getOr(route, 0) + 1)`），错误表刻意保持稀疏，
  于是报告逐路由的错误读取就是回退值在做实事——干净路由不做存在性
  测试直接答 0。报告先把键集排一次序（内建 Map 的配对遍历不承诺顺序），
  每列都经 `getOr` 读取；`tests/examples/collections.test.rho` 的钉核住
  对齐表格、最差均值扫描，以及从两侧钉住的急切回退法则（命中丢弃
  回退值，未命中回答它，实参在两次读取中都求值）。
- **`examples/projects/binstore` —— 一块缓冲之上的视图记录库** ——
  字节缓冲面的多模块展示：vendor 依赖 `binlib` 在一个 `Bytes` 缓冲上
  暴露定宽记录库（id u32、数量 u16、重量 u16，全部大端），消费者在
  调用点切出记录视图（`all[r*8..r*8+8]`），解码器借用读取——这是
  E0216 逼出的形状，返回视图会悬垂，所以解码器收视图。项目自己的
  套件钉住线上确切字节、两条重量路径（库的整缓冲遍历与报告的逐记录
  视图落在同一个总数上）、查找的两侧，以及逐行的渲染报告。四者全部
  以双语标题进入站点画廊；项目随 playground 的示例树携带。
- **发布策略——一次发布如何被叫定，0.1.0 稳定什么** ——
  spec/versions.md 长出版本法则的发布与稳定两半。预发布以
  `0.1.0-alpha.N` 发布到 npm 的 `alpha` dist-tag 之下，`latest` 留给
  0.1.0（Release 工作流现在从它发布的版本推导 dist-tag：带预发布
  标识符的版本以 `--tag alpha` 出行，朴素版本保持默认的 `latest`）。
  冻结判据被陈述并被计算——changelog 新的 `### Breaking` 标题之下
  连续 14 天没有破坏性条目（从该节自身的 git 历史读取；今天仍坐在
  `[Unreleased]` 里的破坏性条目见之即红）、语法索引绿、且
  `node tools/release-gate.mjs` 绿——前两条腿由新的 `freeze` 门槛
  （`tools/freeze-check.mjs`）运行，以 lockstep 方式加入
  docs/release-gates.md 的门槛表与运行器。0.1.0 稳定性声明钉住第一
  份发布线所约束的东西：参考手册的语法在 0.x 规则下冻结（`0.x.0`
  可以破坏，`0.x.y` 不可以），std 单元乘自己的 `// version:` 行移动。
  0.1.0 之后破坏性变更是一次带迁移说明的 minor bump，需要第二次
  破坏时，语言版次（edition）是长期机制。spec/zh/versions.md 携带
  全文的中文孪生。

### 变更

- **无快照迭代：字符串就地解码，Map 与 Set 带上快速失败的修改计数器
  ——最常见的循环不再在启动之前先分配** —— `for c in s` 不再把整条
  字符串物化成 `Array[char]`：一个游标沿字节偏移前进，每次迭代通过
  新的 `rho_str_decode_at` 按照与 `chars()` 相同的法则解码一个标量
  （无法加入良构 UTF-8 序列的字节产生一个 U+FFFD，并恰好消耗一个
  字节；`for i, c in s` 仍绑定字符序数，因此每一条既有的钉都保持原
  值）。`for x in set` 与 `for (k, v) in m` 直接走表自己的槽位——
  新的 `rho_ht_live`/`rho_ht_key`/`rho_ht_val` 逐槽读取器（含
  `8`/`8f` 与借用 `_b` 孪生）直接从对象读取 cap、修改计数器与每个
  槽位，扁平的 `(k, v)` 模式直接从条目绑定键与值，因此字符串循环、
  Set 循环与扁平 Map 循环不分配任何东西（编译器套件新增的 IR 扫描
  钉在循环函数里数出零 `allocStruct`/`rho_alloc`，`iter/*` 的
  claimcheck 探针钉住调用点：没有快照助手、没有对构建器、每种形状
  只有一个借用读取器调用点）。整对形式 `for kv in m` 绑定一个堆元组，
  因此每次迭代恰好分配该绑定所拥有的那一个对——但依然没有入口处的
  条目规模快照（旧的 `rho_map_pairs` 快照遍历及其六个宽度变体已删除）。
  缘由：旧循环违背"按用付费"法则，启动前先付 O(n)。破坏性变更：旧的
  "循环体内随意修改"语义被 Java 法则取代——Map 与 Set 对象长出一个
  修改计数器字（布局由 32 -> 36 字节），每次被计数的修改都会使其递增
  （`set` 含覆盖、`add` 一个新元素、删除一个现存键；无效果的 add、
  删除不存在的键与一切读操作都不递增），循环在入口记录代数，其逐迭代
  检查在任何槽位读取之前比较，以新的 kind-11 记录陷阱
  （`map changed during iteration`，消息钉在池字里；`index`/`length`
  携带记录的代数与检查读到的计数器；`offset` 点名循环——发现变更的
  检查所在之处，与其他每种记录的"检查在哪运行"法则一致；`break`
  之前的修改不会留下会失败的检查）。迭代顺序保持槽位顺序，在工具链
  版本内确定——旧快照走的正是同一顺序，因此每条顺序钉都原样成立。
  法则在 overview 的迭代条目与 Map/Set 小节陈述（英中双语文本同步），
  漂移 harness 读取新关键词，编译器套件钉住陷阱记录（两个代数、循环
  的位置、消息字节、被调函数体内的修改仍在循环处上报、陷阱后的干净
  重入），registry 用陷阱记录探针（`formap/mutation-trap`、
  `formap/removal-trap`、`formap/kv-mutation-trap`、
  `formap/callee-mutation-trap`、`formap/mutation-trap-reentry`、
  `evalorder/set-mutation-trap`）与干净法则探针
  （`formap/other-map-writes`、`formap/noop-shapes-clean`、
  `formap/drain-via-keys-array`）换掉两个快照行为探针。
- **单一可变性法则：穿透绑定的每一次写都要求可变的根** ——
  `let xs = Array.new(); xs.push(1)` 与 `let m = Map.new(); m.set(k, v)`
  能编译，而 `let c` 上的 `c.bump()` 被拒绝（E0218），于是"默认不可变"
  对字段成立、对集合不成立，这个分裂直到读者把两者放在一起比较才
  看得见。可变性现在是绑定的属性，处处如此：内建变异器（`Array` 上的
  `push`、`pop`、`set`、`setUnchecked`、`insert`、`removeAt`、`clear`、
  `truncate`；`Bytes` 上的 `push`/`set`/`setUnchecked`；`Map` 上的
  `set`/`remove`；`Set` 上的 `add`/`remove`；`Slice` 上的
  `setUnchecked`；SIMD 窗口存储）、下标写（`a[i] = v` 及其复合形式，
  覆盖数组、`Bytes`、定长数组与切片）、以及 `mut self` 调用——各自
  在 `let` 根上以 E0218 拒绝，复用 mut-self 的语气并点名方法
  （`receiver of a mut call must be a mutable place: 'xs' is immutable,
  and 'push' writes through the caller's object — change its declaration
  to 'let mut xs'`），写进会随值死掉的新鲜临时值
  （`Array.new().push(v)`）同样拒绝。读者在 `let` 上保持自由：`get`、
  `len`、`has`、`keys()`、`values()`、`getOr`、`contains`、`indexOf`、
  `first`/`last`、`*Unchecked` 读取、再切片与迭代——`for (k, v) in m`
  在进入循环时快照表，迭代 `let` 映射是读不是写。参数是与其他绑定
  一样的绑定：主体穿透其写的参数声明为 `mut xs: Array[T]`（闭包写
  `fn(mut m: Map[K, V]) -> ...`），循环头可以拼 `for mut x`（或
  `for mut (k, v)`）让元素绑定可写——`for i, v in` 形式的可选下标
  绑定无论如何保持不可变计数器。调用方不欠任何拼写：`let` 绑定交给
  `mut` 参数可以编译，因为数组是引用，参数的 `mut` 正是被调者的写
  所骑的声明。字段写本来就拒绝 `let` 根；变异器与下标写加入了它们，
  迁移把变异器可达的每一条声明在 std、examples、tests 与 showcase
  里翻转（每条拒绝点名其绑定的机械重写——计划中的 `rho lint --fix`
  会为用户代码把它机械化）。概述在 §2"单一可变性法则"一处陈述该
  法则（中英双语）；错误页的 E0218 条目覆盖整个族；语法索引新增
  `tests/syntax/mutability.rho`（编译、运行、无泄漏）；编译器套件在
  `let` 与 `let mut` 上钉住每个变异器族、读者自由、参数与 `for mut`
  形式、遮蔽重绑定的作用域与格式化往返（`mutability-law.test.ts`）；
  七个 claimcheck 探针（`mut/push-let-refused` 至
  `mut/for-mut-and-readers-let-ok`）经真实管线持住该法则。
- **`pub` 在每一种项上、每一个文件里都只有一个含义** —— 那条虚假的
  拒绝已删除。`pub` 把一个项标记为其模块的表面——对导入者可见、由
  `rho doc` 列出——并且在每个文件里都被接受于结构体、枚举、trait 与
  常量之上；旧检查器曾在根文件里以 "'pub' on a struct is not supported
  yet" 拒绝这些类别上的 `pub`，而这条消息错了两层（导入的项本就全部
  可见，`rho doc` 本就只列 pub 表面）。在程序或库构建的根文件中，
  `pub fn` 额外向宿主导出——这条法则不变，`rho build --lib` 依然只以
  根文件的 `pub fn` 为根。法则在 overview 的模块一节陈述一次（§7，
  英中双语文本同步）；`rho doc` 新增 pub 常量的列出（`## Constants`，
  `pub const NAME: T` 契约行），每种 pub 类别都有渲染；以根文件身份
  检查一个 std 单元（`rho check std/bits.rho`，单元的 pub fn 承担导出
  角色）现在干净通过。claimcheck 注册表钉住新行为
  （`modsurf/pub-surface-import`——非根文件的 pub 结构体、枚举、trait
  与常量全部经导入可用且无泄漏——以及 `pub/root-surface-kinds`——
  同样类别在根文件自身被接受）。
- **错误约定，成文并落地：每个单元一个 `XxxErr`，跨越点用 `From` 桥，
  报告交给 `Show`** —— spec/style.md 的错误一节从两条扩成完整的法则
  （中英同步）：错误类型是可匹配的 `pub` 枚举，名为 `<Thing>Err`，以
  `Result[T, ThingErr]` 传递，变体携带位置（理由与所在之处同行）；调用
  其他单元的地方用 `impl From[E] for F` 把跨越点桥接一次，每个调用点只
  写调用和一个 `?`——没有逐点的 `mapErr` 阶梯；`Result[_, string]` 只
  属于 `main` 和示例；失败行由编译器合成的 `Show` 打印——`error:
  Font(Truncated("…")) at example.rho:29:9`，变体名、载荷与位置。落地到
  仍在手写跨越的单元：std/svg 在顶部声明一次
  `From[geom.GeomErr] for SvgErr`，五处几何跨越点读起来就是普通的调用；
  std/design 以同样的方式把 `GeomErr` 桥进 `DesignErr.GeomErr`（四处）；
  std/image 的 IDAT 解压与 std/audio 的 dsp 跨越丢掉手写的包装助手，换
  成桥（`From[InflateErr] for ImageErr`、`From[dsp.DspErr] for
  AudioErr`——频谱调用唯一可能撞上的 dsp 拒绝是尺寸法则，这里答作
  `BadParams`）；每个拒绝与包装助手写的逐字节相同，design 与 svg 的
  驱动新增桥接拒绝探针（一个非有限坐标在 std/geom 内部被拒，落成包装
  变体，按名字匹配），claimcheck 注册表也添了 `err/from-bridge-std`
  探针钉住两层 `?` 的形状。std/tex 的 `TexErr` 转为 `pub`，调用方从此能匹配
  该单元自己的错误类型——这是最后一个调用方无法命名的 std 错误类型。
  std/font 与 std/tex 的文档围栏如今用可运行的两单元、三单元链教授这
  一约定（一个小的本地枚举、各配一个 `From` 桥、裸 `?` 跨越、没有
  `mapErr`），tests/language/error-from.test.rho 把语言形状钉进代码：
  桥接的 `?` 提前返回、内层变体穿过两层包装仍按名字匹配、`Show` 文本
  逐字符钉死。
- **JS 胶水为 `i64` 接受安全整数** —— `i64` 参数（标量、`Array[i64]` 元素，
  或组合类型内部的 i64 槽）接收 `bigint`，也接收满足
  `Number.isSafeInteger` 的 `number`（以 `BigInt(v)` 转换）；其余照旧得到
  点名参数的 `TypeError`，措辞为 "an i64 (bigint, or a safe integer
  number)"。结果保持 `bigint`——超过 2^53 的精确性是成文的法律，
  `Number(bigint)` 仍由调用方自行选择。生成的 `.d.ts` 在 i64 参数上写
  `bigint | number`，结果上写 `bigint`（裸的 `rho build --dts` 风味两个
  方向都保留引擎的 `bigint` 行）；互通页的现场演示按同一条法律接受
  number 写法。
- **破坏性变更：字符串字面量中的 `\xNN` 只接受 ASCII（00–7F）** ——
  Rust 的规则，堵上字节拼写悄悄表示码点的混淆：如今的 `"\xFF"` 是
  `ÿ`，一个读起来像字节的两字节字符串。现在这一拼写被拒绝（E0005），
  修复建议点名两种合法拼写——要标量写 `"\u00FF"`，要原始字节写新的
  Bytes 字面量 `b"\xFF"`。字符字面量的 `\xNN` 仍是该码点的标量（单个
  `char` 没有字节/文本的歧义），`\x7F` 及以下的每个 `\xNN` 照常工作。
  仓库自身的源码无需迁移——std、示例与测试里现存的 `\xNN` 转义全部
  本就是 ASCII。
- **`assert(cond, msg)`（连同 `debug_assert`、`unreachable`）接受插值
  消息** —— 人们想写的消息是 `assert(x < n, "${x} >= ${n}")`，如今它
  能编译了：静态部分与普通字面量一样进字符串池，插值出的值在陷阱时刻
  格式化进陷阱记录指向的消息字节，宿主经由与从前相同的 msgPtr/msgLen
  对打印格式化后的文本——`assertion failed: 10 >= 5`——任何宿主表面
  （CLI、进程内运行器、playground、web worker）都无需改动。插值按
  普通模板法则做类型检查（每个片段的类型、`Show` 派发与格式说明），
  片段只在失败路径上求值，普通字面量消息的行为分毫未变。消息仍必须是
  模板表达式：计算出来的（运行时构建的）字符串没有可放置的编译期
  部分，会被 E0200 拒绝，消息点名该法则与模板拼写。

- **当年因字节成本被回退的两个 fir 变换，在现在的 pass 架构上重新落地：
  累加链融合与 while 条件取反** —— 逼它们退场的站点包体上限已是废止的
  政策（模块大小只记录事实，从不是目标），两者带着回退信息里承诺的
  "不健全形态"法则归来，法则就编在计划扫描自身的守卫里
  （`packages/compiler/src/wasm/emit.ts`）。**累加链融合**（计划
  `skipStore` + 无生产者的 `skipGet` 对）：一串 `acc = acc + p` 求和——
  单写临时量、累加器只被本轮的下一次加法读回——把滚动值留在操作数栈上，
  链头一次 `local.get acc`、链尾一次 `local.set acc`，中间的 set/get
  往返全部删去；纯按位删除、从不重排，所以每个值都逐位不变。两种不健
  全形态被拒，其法则就是扫描本身：**交错累加器**（展开后的
  `n += 1; s += c`）把延后的栈值一个个压在一起——操作数栈跨链是 LIFO
  的，所以"被跳过的 store 到它的消费者之间"这段跨度里只允许停放折入该
  消费者的值（扫描要求跨度内每条延后指令沿它的单读者链到达下一个成员，
  每条普通指令发射中性且不消费任何停放值）；**跨累加器搬运**
  （`a = a + x; s = s + a`）经交换律 rhs 匹配到下一成员的形状，但它的尾
  store 写的是另一个累加器——本轮最后一次保留下来的 store 必须写回头
  store 所写的同一个累加器，否则下一个链头读到陈旧的局部。发现是纯结构
  的；跨度法则对着最终候选集读，经"丢弃再验证"的不动点收敛——因为后发
  现的步骤可能把前一步跨度里的 store 跳掉。**while 条件取反**（计划
  `invertCmp`）：无 if 的 while 的条件生产者以取反形式发射，分支测试随
  之丢掉 `i32.eqz`——每个内核每轮循环省一条；整数可自由取反（有符号与
  无符号都成立——`ult` 恰是 `uge` 的否定），浮点只允许 `eq`/`ne`，因为
  `lt` 与 `ge` 在 NaN 操作数上同假。重落地还记下了 FIR 的取证更正：首
  次提交的信息说两种不健全形态都在落地前被拒，但发出去的代码两种都没编
  进去——重建回退前的树跑这两种形态：搬运形态**误编译**（`a += 2;
  s += a` 跑 7 轮答了 14，而拼写要求 56），交错形态在那棵树里根本没形
  成（当时没有 unroll 被触发），所以两个拒绝都从未被检验过。按当前内核
  测得（fir 的 tap 循环如今已完全展开，链是每个采样循环 32 个成员）：
  fir 模块 5877 -> 5748 字节、发射指令 2387 -> 2320，tap 循环每轮
  360 -> 297 条（31 个融合边界——每 tap 的 `load, load, mul, get acc,
  add, set acc` 变为 `load, load, mul, add`——另加 5 处循环测试取反）；
  luma 4754 -> 4749、fnv 4500 -> 4496、mandel 3885 -> 3883 字节；四个
  内核的校验和前后逐位一致。编译器包体字节记为事实、从不作为目标：站
  点的 compiler.js gzip 由 202344 -> 203391（跨度法则的机器比首切的
  纯发现版扫描更贵）。钉子：融合后的"一头一尾"形状、骑行跨越上的 f32
  舍入法则（2^24 + 1.0 在每次加法处被舍去）以及两种拒绝各自的未融合
  局部流量，在
  `packages/compiler/test/acc-chain-invert.test.ts`；探针
  `opt/accfuse-fires`、`opt/acc-transfer-refused`、
  `opt/acc-interleave-refused`、`opt/condinvert-fires`、
  `opt/condinvert-nan-refused` 加入 claimcheck（+5）。fir 笔记
  （`lab/notes/fir-tap-loop-gap.md`）把这对变换改述为已落地，附测量表
  与取证更正。
- **interop 演示按文档的新顺序讲解 extern 边界**——先讲自然的
  JavaScript 值，再把裸指针编码放到垫层之下作为逃生口。npm → rho 方向
  的 `words` 单元与 npm-interop README 过去以裸形式开头（"字符串 RESULT
  是宿主先通过模块导出的 rho_abi_alloc 分配好的对象，然后指针才回来"），
  胶水的编组只是个括号补充；如今它们先讲宿主实际经手的东西——进来的是
  解码好的字符串，出去的是普通字符串与数字，`null` 是分配失败的报告
  ——并把借用/分配编码命名为只有 `rho run --extern` 垫片才需要自己实现
  的法则。README 的宿主路径说明也把编译器的 `typedImports`
  （`instantiateRho`/`run`）与胶水并列为编组路径，并如实写出唯一差别：
  缓冲参数在那里以宿主可以留过这次调用的全新副本到来，而胶水只为这次调
  用借用一个视图。演示契约没有动——演示宿主从来都是通过胶水说自然值；
  同样三个 extern，同样的钉住输出与拒绝，`tools/jscaller.test.mjs` 与
  `demo/interop/npm-interop/third-party/test.mjs` 原样通过。
- **playground 页面是一个真正的 IDE 外壳**——图标栏那种一次只看一个视图的
  侧栏没有了。左栏现在纵向堆叠三个可折叠分区——EXPLORER（项目文件树、
  涵盖单文件与完整工程的示例库、带过滤框的标准库，各自都是可折叠的分组）、
  OUTLINE 与 TOOLS（分享链接、.wasm 下载、自动换行设置）——每个分区头都是
  带着真实 `aria-expanded` 的折叠箭头；底部面板有六个标签——Output、
  Problems（带角标）、Input、Exports、Module，以及一个真正可用的 Tests
  标签：它发现工程里的 `*.test.rho` 套件，在同一个 worker、同一个时限下
  逐个运行，从退出值读出判定（套件多于一个时可一键全部运行）——编辑器
  仍是占主体的区域。两条拖拽分隔条与手机抽屉都保留；标题栏保留
  Run/Format/Share/Download。DOM 法则由 site 套件的 IDE 测试钉住（三个
  分区、Explorer 的三个分组、六个标签、恰好一个 Run 按钮），阅读顺序的
  几何探针与截图并列留存。
- **编译器的 const-at-use 扫描与死绑定清理甩掉了二次方走查** ——
  两处对扁平输出形态（一个很长的函数、上千个单次使用的局部变量）收二
  次方税的编译期扫描，如今一个改为索引、一个改为批量。`planFunc` 的
  const-at-use 读者搜索（`packages/compiler/src/wasm/emit.ts`）过去对每
  个单写临时量都用 `find` 扫整条指令表来回答"谁读我一次"——每个函数
  O(生产者数 x 指令数)；计划现在为每张表建一个读者索引（每个局部记第
  一个读者，缺席处与 `instrReadsLocal` 谓词完全一致：dup 复制、drop 丢
  弃、store 字段的基底不算读），读者查找降为 O(1)；枚举以
  `instrReadLocals` 导出在谓词旁，两者在每条指令族上一致的法则由
  `packages/compiler/test/const-use.test.ts` 的一致性电池钉住。
  `cleanupOrphans`（`packages/compiler/src/constprop.ts`）过去每删一个绑
  定就 `indexOf` 加 splice 一次，级联删除要付 O(删除数 x 表长)；现在先
  把待删局部收进集合，再对每张被触及的表做一次保序压缩，重复投喂的拒
  绝与原来的索引检查一致。两个补丁前后编译产物逐字节相同（97 个模块的
  examples 语料哈希一致），所以收益是纯编译时间：单次编译 CPU
  （min-of-3，`process.cpuUsage`，不受负载影响；2026-12-19）在 12000 规
  模的形态上 1907 -> 188 ms（大量单用局部）、1551 -> 137 ms（等长局部
  链）、1559 -> 143 ms（一个长函数）——少 9-11 倍 CPU——N 对 4N 的编
  译节奏比也从二次方带（8.5-21.7x）落进线性带（2.8-4.4x）。
- **IDE 外壳的打磨轮：快捷键走出编辑器，一轮测量修好了截图看不出的毛病** ——
  页面的快捷键现在在页面任何地方都响应，而不只在编辑器里：Ctrl/Cmd+Enter
  运行、Ctrl/Cmd+S 格式化，从侧栏、面板或按钮上按都算（保存键甚至在语言
  服务就绪之前就被认领，浏览器自己的保存对话框从页面上永远够不着）；F8
  沿 Problems 标签的问题列表逐个走（Shift 反向、两端回绕），把光标落到
  每条诊断的区间上并在状态栏报出步数；焦点在底部面板里时 Esc 关闭面板——
  桌面编辑器的法则，与抽屉原有的一条并列。落点是看得见的：Problems 行的
  点击（以及每次 F8 停步）让对应区间起一次脉冲——编辑器里一拍即逝的
  `rho-pulse` 底色，淡出即撤（`prefers-reduced-motion` 下改为静止底色）。
  Tools 分区长出了这些键应得的键盘块——运行、保存、重命名、F8、Esc 以
  文本和 kbd 片呈现，双语齐备，没有一个键再藏起来。同一轮测量（无头
  Chrome 里的计算样式，明暗两套）修好了像素看不出的东西：文件标签条的
  `+` 原来带着浏览器默认按钮外观（暗色下是一块灰色 outset 方块，对比度
  2.1:1）；明色方案的侧栏小标题、行号、状态栏读数与"强调色当文字"的
  标记（ρ 徽标、文件字形、根文件小片、结果值）在各自的底色上都低于
  4.5:1 的小字线，现在全部过线（只在明色里加深 IDE 自己的别名——暗色
  一动未动）；明色的注释 token 与补全弹窗的 fn 小片也加深过线；Explorer
  的分组标题改用分区标题的同一副嗓音（同字号、同字重、同字距）；Tools
  的分享输入框与 Copy 按钮对齐；注释 token 在明色方案显示代码的所有地方
  （文档页也算）都加深了一步。
- **包的"进注册表之前"消费故事写进了安装者真正会看的地方，模块类型的事
  实就摆在旁边** —— 每一条主张都对着真实打包出的 tarball 驱动过。根
  README 的 Packages 一节、编译器 README 的 Install 一节和 CLI README 的
  安装区域现在写明的是验证过的做法：用 `pnpm pack` 打包各公开包（pnpm
  会把包间 `workspace:^` 区间改写成普通的 `^0.1.0`，而 `npm pack` 把协议
  原样留下，消费方的 npm 会以 `EUNSUPPORTEDPROTOCOL` 拒收该 tarball），
  然后在**一条 npm 命令里装上全部 tarball**——npm 把包间的 `^0.1.0` 区
  间对着同一条命令里点名的兄弟 tarball 解析，只装一个 tarball 则会把
  npm 送去做注册表查询，得到的只有未发布名字的 404；CLI 的全局形式——
  cli tarball 和它依赖的 compiler tarball 放进同一条 `npm install -g`
  命令——也写在旁边，lsp、vite-plugin、playground 和 vscode 的 README 也
  各自写明自己包的 tarball 安装必须带上什么。模块类型的事实就放在讲安装的地方：
  `@play-rho/compiler` 是 ESM-only（`exports` 表只带 `import` 条件，
  `require()` 回答 `ERR_PACKAGE_PATH_NOT_EXPORTED`）；`rho build --web`
  的胶水是 ES 模块，构建它的包要在自己的树里写 `"type": "module"` 或把
  胶水改名 `.mjs`（CommonJS 包里 require 这个 `.js` 胶水会死在
  `import.meta` 上）；`rho build --lib` 骨架的 package.json 已经声明了
  `"type": "module"`，装好的胶水在任何消费方（CommonJS 应用也算）那里
  都按 ES 模块导入——根 README 的 `--lib` 产物清单现在写明这个字段，
  互通页"两个库"的说明也以英文和中文带上了同一事实。README 测试架也长
  出了让它保持诚实的牙：`tools/package-readmes.test.mjs` 打包四个不依
  赖注册表的 tarball，按文档的一条命令形式装好，再驱动装好的目录树
  （`require()` 的拒收、import 跑通 quick-start 程序、装好的 cli 携带
  改写后的 `^0.1.0` 区间）；`tools/readme.test.mjs` 钉住根 README 配方
  的拼写。
- **CLI 的拒收点名最接近的正确拼法，每一条清单错误都按 CLI 的显示法则
  显示路径** —— 对 `rho` 二进制能打印的每一条错误路径做的一次面向生产
  质量的清理，逐条命令对着真实二进制驱动。拼错的旗标或命令现在会点名最
  接近的真实拼法（`rho build x.rho --max-page 4` —— 你是想输入
  '--max-pages' 吗？；`rho buld` —— 你是想输入 'build' 吗？），在小编辑
  距离内大小写不敏感；短旗标（`-Q`）只建议它自己的大小写变体，且仅当该
  旗标确实存在于该命令，附近没有任何候选就什么都不建议。每一条
  `ManifestError` 消息现在都按 CLI 打印器共同的显示法则插值清单路径——
  相对工作目录更短就用相对路径，否则用绝对路径——于是在原地工作的项目
  看到 `error: rho.toml: unknown '[build]' key 'bogus' —— …`，而以前每
  条消息都打印整个绝对路径。`rho run --extern env=missing.mjs` 会说出解
  析器找过哪里，并按工作目录路径法则陈述，而不是装载器的原文（原文把
  CLI 自己的文件当成导入者点名）；因其他原因装载失败的 shim 保留装载器
  自己的消息。`rho help <command>` 拒收第二个主题（"它只接受一个命令名；
  不带参数的 'rho help' 打印完整手册"）——结尾的 `--help`/`-h` 仍打印
  手册——解析器里沉睡的缺输入守卫也补上了同类拒收一直携带的已接受旗标
  提示与手册指针。
- **完整的 `rho help` 手册现在带上每条命令手册的主题段落，正如它自己的
  阅读指南一直承诺的** —— `rho run <module.wasm>` 段、`rho init/new`
  脚手架段，以及 `rho help` 段（陈述 `rho <command> --help` 约定与 `--`
  法则）以前都只能通过 `rho help <某条命令>` 到达，在完整手册的输出里
  缺失。CLI 测试套件里新增的交叉检查对每条命令断言这个子集关系：一段加
  进了某条命令手册却没进完整手册的段落会让构建失败。
- **`RHO_WATCH_DEBOUNCE_MS` 拒收不是非负整数的值** —— watch 段落记载了
  这个约束，但设错的值过去被静默忽略，会话以 50 ms 默认值运行——这是
  法则为"绝不静默忽略"的 CLI 里仅剩的一处静默忽略。现在开跑之前先读该
  覆盖值（设错的以值和约束本身拒收：exit 1、无横幅、什么也不 watch），
  与启动时解析不到的目标同类。
- **编译器把内联器重新打开的闭包调用去虚化** —— fn 值作为实参传递会杀死
  降级器的同帧去虚化事实（`lower.ts` 的 `devirtFacts`），但当接收该实参的
  函数被内联后，它的形参就成了调用者帧里持有调用者闭包对象的普通本地
  变量——一个新的内联后通道（`devirt.ts`，紧随内联器、常量折叠之前）会在
  被调用者可证明是同帧 `allocClosure` 的对象时，把内联体里的
  `call_indirect` 改写成对提升体的直接 `call`。事实追踪的是对象，不是
  变量的独占性：副本、移动、`let` 初始化与 dup 携带它；其他任何重定义、
  `drop`、以及两臂不一致的分支合并杀死它；逃逸（实参、存储、捕获）从不
  杀死它——闭包对象的 fnref 槽（+12）只在创建时写入一次。每个 `while`
  先跑一趟记录通道，其不动点只接纳「入口事实与环内每次赋值都同意同一
  闭包位」的本地变量——稳定形参上的逐迭代副本链合格，循环内重赋值本地
  变量上的副本链不合格；嵌套循环内的改写以外层循环的表为门。改写在 ABI
  上完全等价（被调用者保留其 env 实参的消费；RC 插入与余额校验器看到的
  是一次普通调用），随之删除死掉的槽读取，得到的直接调用就是 wasm 引擎
  的普通内养料。lab 三件套的交错 A/B（同一次运行）实测：急切
  `map`/`filter` 管线的每元素两次间接调用变为直接调用，循环快 40%
  （eager/loop 2.85 -> 1.78），eager 模块字节 4648 -> 4600；lazy 视图的
  融合循环与手写循环不受影响，四个 lab 内核编译字节相同、校验和逐位
  相同（无 fn 值，无改写面）。拒绝即是健全性：循环携带的重赋值、数组与
  字段喂入的被调用者、trait 对象派发（`allocDyn` 的 vtable 基址刻意不予
  追踪）保持间接——由 `devirt: post-inline pass` 套件与 claimcheck 的
  `devirt/post-inline-inlined-caller` 探针钉死。
- **长度已知时切片索引卸下边界检查** —— 编译器的计数证明现在接纳切片
  视图的长度字作为界，在裸计数器步进前位删除内联检查组：对切片的
  `for i in 0..n { sum += row[i] }` 行走不再带逐元素的长读加比较对
  （slice-window 内核实测快约 31%；安静机墙钟复测归 lab 记录）。健全性
  立于切片是匿名值结构——三个视图字是函数本地副本、任何调用都改不动
  ——拒绝情形在 spec 里写明：条件拼写的循环（`while i < s.len()`）保留
  检查，证明读不了的形状拒绝消除。
- **切片边界消除覆盖条件拼写的界** —— 区间分析现在也跑在切片接收者上：
  `while i < s.len()` 行走把视图的长度字当作条件快照（条件每次迭代重新
  导出它；体走查拒绝视图唯一的改动子——重绑定——而其余一切指令、包括
  外来调用，都对值结构长度中性），索引区间落在 `[0, len)` 内的位点在
  与计数法切片删除同一个外部读者不动点下摘除内联检查组，步进前法则就
  在区间内部（步进可能已跑过的位点观察到计数器移到界本身，余量折叠为
  0，检查保留）。写位点与填充走同一条证明；GVN 共享负比较的形状携带
  归纳自身的同一性条款。范围划得精确：每个被踪收接收者都是视图的循环
  用视图的体法则，而切片界旁的堆法则保持严格（外调用在别名可能够到数
  组处维持拒绝）、下降行走保留检查（入口列表的长度字不是条件快照）、
  批量字节 copy/fill 改写仍拒绝切片窗口（其接收者追索以集合为键——
  已命名后续）。首个切片落地记为拒绝的形状现在带九枚正向钉与六枚拒绝
  钉（slice-bounds 共 26 枚），claimcheck 557 → 558，新增
  bounds/slice-condlen-elided（条件拼写的窗口行走，运行 + 泄漏检查）。
- **playground 填满视口** —— 页面布局变为全高应用框：playground 路由上
  文档绝不滚动，编辑器以 140px 下限吃下剩余高度、面板内滚，手机保持一屏
  高的单内滚器，不支持 `:has()` 的浏览器保持页面流兜底。
- **单行 `if` 表达式在格式化后幸存** —— 写在一行且适配 100 列预算的链
  保持单行（法则单向：跨行书写的链绝不被合并；花括号内的注释仍强制多行
  形式）；整链共同决断。
- **`Bytes` 拼接拒绝时点名出路** —— 检查器对 `Bytes` 操作数上 `+` 与
  `+=` 的诊断点名受祝福的拼法（"append into one buffer with
  std/bytesio's extendFrom instead"）；拒绝本身是有意的，保持不变。
- README 的 std 尺寸主张改为实测而非继承：每单元 `Lines` 列携带本树
  `wc -l std/*.rho` 给出的计数，仓库布局表列出探针目录。
- **计算填充预 sizing** —— 新鲜数组加每迭代存一个计算标量的计数 push
  循环，编译为一次精确容量分配加边界已证的元素存储，取代翻倍 push 序列
  （峰值线性内存 fir 685 → 257 页、fnv 45 → 17）；均匀常量填充保留其一
  指令 `memory.fill`，识别不能证明的每种形状保留其 push。
- **std 源码把位工作拼写为编译器的整数位内建** —— 凡旧形式是某条内建的
  精确手工模拟处（bitset.count 的 `popcount`、hash 与 random 各轮步的
  `shr_u`/`rotl`、字节写入器推 `shr_u(k)` 抽取）；摘要、流与生成文件由
  既有套件钉住不变。
- **网站上每个可运行的 rho 代码卡都在 playground 打开** —— 每张卡的
  栏带构建期"Run in playground"链接，其 href 在 `?code=` 查询里携带卡片
  展示的源码（无 JavaScript 也可用），外加 Copy 按钮；指南与 spec 概览
  以全墨色渲染正文。
- **展示示例达到质量标准** —— 每个文件都有"说清它教什么的标题、单主题形状、
  地道的 std 用法"；Result-match 金字塔坍缩为 `?` 链（main 不能返回
  `Result`，示例改为教那个形状）；防御性的 `0 - 1` /
  `math.acos(0.0 - 1.0)` 拼法处处消失（`-1` 与 `-1.0` 能编译）；除随
  重写重新推导的 expect（`02`、`20`）外输出逐字节相同。
- **`rho_abi` 自定义节携带每个导出函数的源参数名，生成的 TypeScript
  表面拼写它们（ABI 版本 2）** —— raw 声明、ES 模块 glue 的声明与
  TypeError 都从该节点名参数（`parameter 'pin'`，此前是 `arg0`），该节未
  点名的参数回退到位置 `argN` 拼法。清单的 `[web.views]` 键刻意保持
  位置制（`arg0`、`result`）。
- **网站导航分组，着陆页变短** —— 顶栏各页手工维护的链接清单收拢为四个
  稳定类别、每页相同（Learn、Reference、Ecosystem、Project）；着陆页保留
  四节（1280 宽窗口下 6349 px，此前 9175 px）；顶栏版本标签不再手抄
  ——从 workspace 根 package.json 推导。
- **std 库的 API 文档补齐，并保持如此** —— 25 个单元里曾有
  65 个空文档格（std/checked 的全部算术表面、编解码器与解析器的错误形状、
  值形状、`text.compare`、`bytesio.loadBE`）；每个格子现在都带精确的
  `///` 行，trait 与 impl 方法携带自己的 doc 字段，`tools/std-doc.test.mjs`
  对任何空的 pub 表面文档格失败。
- **playground 把标准库当作始终可导入** —— 敲下 `import "std/json";` 的
  时刻它就解析，无选择器、无文件加入项目——标签条的 std 选择器消失，std
  单元绝不是标签。每个单元的源码以一个惰性加载块乘网站构建；同名项目文件
  保有优先权。
- **interop 故事发行其发布形状** —— `rho_abi` 格式版本重置为 1（首个
  已发布 ABI；版本只在已发布 ABI 不兼容变更时升——开发编号只活在仓库
  历史里）；发布随 `rho build --lib` 到来，它把 TypeScript 应用作为包
  安装的产物集写进一个 `--out` 目录：以库身份编译的 `<name>.wasm`（可达
  性根只有 `pub fn` 导出，`main` 在那里是死代码，导出从未触达的一切随它
  tree-shake）、每次调用实例化新鲜模块的 `<name>.js` glue、`<name>.d.ts`
  与 `package.json` 骨架。两库并肩安装互不冲突（每个生成名都携带其模块
  名）；vite 插件按 `rho` 字段识别已安装的包，经同一 glue 伺服其预构建
  wasm。
- **向字符串追加标量不再分配中间单值字符串** —— 插值恰含一个标量片段的
  `s += "${expr}"` 降级为一次把片段直接格式化进累加器缓冲的
  `rho_str_concat_*` 调用；每字符追加的每条 std 文本路径无需改源即乘此
  杠杆。
- **std/nn 的逐元素族与两个 SGD 步加入四通道 SIMD 行走** —— `add`、
  `sub`、`hadamard`、`scale`、`sgdStep` 与 `sgdMomentumStep` 经
  f32x4Add/Sub/Mul 每步走四个元素——对包括 NaN 载荷与带符号零在内的每个
  输入都与标量循环逐位相同；`db` 劈成逐列链（逐位精确，约 1.1x）；仍为
  标量的形状按当前编译器重查过理由。
- **网站其余文档页完成全双语通行** —— /guide 的十七节、/interop 的卡片
  说明、画廊的组散文与每个示例标题、std 的 source 链接与 api 页生成散文
  都随语言切换；十条说明曾以 textContent 切换 `<code>` 标记（渲染出字面
  标签）——现按 HTML 切换。漂移钉把本地化内容按在源上（每个画廊示例
  需要 `EXAMPLE_TITLES` 条目；每条 std 标语必须等于构建解析出的头）。
- **spec 页追上已发布语言** —— 补上所缺六节（SIMD 向量、集合字面量与
  构造糖、函数重载、`rho doc`、格式化工具、Modules and WASI），均改编自
  spec/overview.md 并在中文片段 1:1 镜像；陈旧措辞清理（管线一节说明
  默认构建在 `rho` 命名空间不导入任何东西）。
- **最新表面接受同一套契约纪律** —— 类型化数组边界的边缘闭合
  （恰落在 64 KiB 页界上的载荷、拒绝点名完整字段路径的深度二复合体、
  零长视图、释放顺序、严格 `[web.views]` 拼法），预 sizing pass 补齐识别
  边缘（每种槽宽都触发；LCG 组合被证明在触发），std 边缘加入（bitset 的
  64 边、全一播种的 XXH64、splitmix64 计数回绕）。
- **最新表面的负向与边缘法则就此钉住** —— V128 窗口拿到后半
  （检查式 STORE 记录与加载同形的 OOB、负下标钻不过去、Bytes 窗口在未
  对齐下标处往返、`+Unchecked` 拼法是逐位相同的孪生）；web glue 余格闭合
  （Option 参数把 null 映射为 None、i64 乘精确 bigint 越过 2^53、结构体
  Err 载荷把转换后对象交给抛出的 RhoError）；运行 worker 忽略限额已答
  timedOut 之后到达的应答。
- **playground 的程序输入（stdin）从顶栏按钮排移进编辑器列** —— 标签条
  与编辑器之间的一条带标签条带，就地喂食；冗余的提示句消失。
- **playground 页面如今按它托管的程序自上而下阅读** —— 先代码（带文件
  标签的编辑器），其下程序输入，再下动作与这些动作产出的输出；顶栏不保留
  页面的任何控件。两处诚实修复随行：文本模式下 stdin 的 Clear 按钮真的
  消失，Tab 进入编辑器时显示站点的键盘焦点环。
- **网站的 spec、风格指南与更新日志页成为双语** —— 语言切换交换每页的
  主体区域，而不只是 chrome；`/changelog` 把 `CHANGELOG.zh.md` 逐发布合并
  到英文结构上渲染（翻译未赶上的发布回退英文——规则在页上以双语陈述）；
  `spec/zh/overview.md` 全文翻译规范。漂移钉把每对按在一起。
- **循环提升吸收循环自己的长度读取** —— 在函数体可证明不变异任何对象头
  的循环内，每个带注解的 len 形调用位点被替换为该 pass 已提升的那条长度
  局部的拷贝，`while i < a.len()` 于是对单个前导加载比较（仅借用调用；
  体内的 push/append、重绑接收者、带变异的嵌套循环、外部调用保留每次
  迭代的调用）。
- **破坏性（仅 TypeScript 表面）：glue 与声明的生成 TypeScript 名以模块
  自己的名字为前缀** —— 名为 `app` 的模块声明 `AppRhoModule`、
  `AppRhoError`、`AppRhoImports`、`AppLoadOptions`、`loadApp` 入口与带
  前缀的复合体——两个 glue 导入同一源零标识符冲突；错误的运行期 `name`
  属性保持 `"RhoError"`。调用方：`load` → `loadApp`，错误类 →
  `AppRhoError`。尚无已发布之物，所以这是干净断裂，不是弃用周期。
- **std 清理，行为一致且驱动钉死** —— fmt 与 props 穿过
  std/text 的 substring 剪裁（私有拷贝删除）、text.padStart 重复其填充
  列一次、dsp 的 fft/ifft 与 parse 的 parseI32/parseI32In 用 `?`、
  omapKeys 与 omapValues 以 for-in 迭代、bigint 的裸 `Some` 位点拼写
  `Option.Some`。
- **批量拷贝/填充识别** —— 函数体在已证边界之下于两个字节集合之间移动
  字节的计数循环变为一条 `memory.copy`，存一条循环不变字节的计数循环变为
  一条 `memory.fill`；两者只在位点携带边界消去的 `_unchecked` 名处触发，
  拷贝助手在 memmove 会与升序先读后写不同的唯一重叠方向上保持标量循环
  自己的字节序。
- **`rho fmt` 排序导入串** —— 只被空白与注释隔开的连续导入收进一个规范
  块，按书写路径排序；注释跨重排保持其描述的导入，重排无法归属的一条让
  文件按原样保持。
- **网站的编译器包停止做 barrel** —— 它如今恰好导出页面读取的那些名字
  （dts 生成器与 wasm 宿主不再双份发行）：128.26 → 124.89 KB gzip。
- **fir 内核的差距收拢：对 Rust 2.33x → 1.28x** —— 发射规划器里的两根
  杠杆：符号修正折叠（拼开的零扩展就是 `i64.extend_i32_u`，比较与分支
  不再发射）与地址行走器共享一个寄存器、差值折进 memarg 偏移。另两个
  变换实测有效但挤不进编译器包尺寸上限，回退并记载，待预算松动再落地。
- **覆盖缺口闭合** —— 语言服务器只在散文之外回答标识符补全；
  std/json、std/time 与 std/csv 的错误位置钉住各自的 `msg@pos`；`rho
  test` 的语义钉住（没有 `// expect:` 头时非零 `main` 返回绝不使运行
  失败）；编译器幸存的两条怀疑就此钉住（泛型体内调用的重载集按实例
  挑选；闭包 env 携带 `weak[S]` 时弱感知的末用否决成立）。
- **网站重平台到 React 19 与 React Router v8 加预渲染** —— 十条路由在
  /rho/ 子路径下构建为静态 index.html，每路由一个 vite 块加共享运行时
  块；页面主体仍出自同一批构建期源；安装故事仅 npm。
- **`rho run --extern [<namespace>=]<module.mjs>` 提供程序 extern 声明
  所导入的宿主函数** —— shim 的默认导出（为对象时）是该命名空间的函数
  表，否则其具名导出是；函数以裸 wasm 导入跨越（i64 为 `BigInt`，富
  `string`/`Bytes` 走借用/分配法则）；shim 未导出的被点函数是一条点名
  每个缺失对的干净错误（实例化前检查）；`--wasmtime` 无法链接宿主函数。
- **vite 插件注册内建 `std` 依赖** —— vite 应用的 `import "std/json";`
  像 CLI 一样解析；其 `stdRoot` 选项选发行目录（默认）、内嵌根，或
  `null` 关闭内建。
- **`demo/interop/js-caller` 是"如同已安装"的 JavaScript 故事** —— 三个
  rho 模块加 `std/fmt`、`rho build --web --dts`，以及导入生成 glue 的
  `@ts-check` 调用方（刻意错型的调用过不了 `tsc`）。
- **五个 snake_case 内建方法拼法改为 camelCase，旧拼法无人应答** ——
  `char_at` → `charAt`、`chars_count` → `charsCount`、`is_nan` →
  `isNaN`、`is_infinite` → `isInfinite`、`into_bytes` → `intoBytes`（限定
  形式随行：`string.intoBytes`）。破坏性，无别名——尚无已发布之物。裸
  snake 内建（`str_len`、`array_new` 等）保持为接受的别名，
  `is_finite`/`is_normal` 暂保其方法拼法。`bytesio.BIOErr` 改为
  `BioErr`，std/props 的 `text_sub` 改为 `textSub`，示例的 snake 助手
  跟进。
- **检查器说风格指南的话：警告 W0201** —— 函数、方法、参数或局部名内
  的下划线，以及不是 PascalCase 且缩写词首字母大写一次的类型、trait 或
  枚举成员，每声明警告一次（`CSVParser` 警告，`JErr` 不警告）；`self`、
  弃用通配 `_` 与接受的裸内建保持其拼法；警告绝不使编译失败。
- **每条 `W0201` 警告以其携带的建议拼法收尾** —— `(write 'textSub')`——
  语言服务器把该子句变成 quickfix："Rename to 'textSub'"，重命名声明与
  打开文件中的每处引用。建议拼法在作用域内已被占用、警告处 token 不再
  拼出被警告的名字、impl 或 trait 方法上时，该修法拒绝。
- **格式化工具在 100 列打印宽度处断行** —— 调用与 `fn` 声明的实参列表
  （一实参一行、尾随逗号）、集合与结构体字面量，以及二元链的顶层运算符
  ——停在行尾。任何断点都缩短不了的溢出行保持单行形式，打印机无法安置
  的注释仍让整个文件原样不动。
- **实例契约落成文字并由探针钉住** —— 导出调用内陷阱之后的实例可复用，
  但绝非崭新——每次陷阱恰好滞留一个对象，trap/reuse 循环间页面绝不增长；
  同一模块的两个实例互不共享；无 main 的库构建什么都不导入。
  `instantiateRho` 如今在 `tsc --strict` 下直接接受 `compile(...).wasm`。
- **`Bytes` 有了 extend：`bytesio.extendFrom(dst, src)`** —— 一次调用
  把 `src` 的每个字节追加进 `dst`，`writeBytes` 改名为它（同实参序、同
  拷贝法则）。长度只读一次，别名因此有定义：`extendFrom(b, b)` 追加原始
  内容的一份拷贝，`b` 最终持有旧字节两遍。
- **诊断码重编号为记载的、无间隙的家族方案（消息逐字节相同——只有码
  动了）** —— `E0203` 推迟初始化/先用后赋，`E0204` match 模式与穷尽性，
  `E0205` 调用/重载/内建实参错误，`E0206` trait/impl/`dyn`/方法解析，
  `E0207` 泛型/推断，`E0208` 闭包/捕获，`E0209` 模块/路径规则；`E0200`
  保持兜底话音。法则在 spec 的 Diagnostics 小节写明，表以数据导出
  （`@play-rho/compiler/diagnostics`），playground 为每条诊断标码，
  LSP 发布的诊断端到端携带码。
- **已知尺寸的 `Bytes` 构建器预分配** —— inflate 的存储块写入器精确
  定尺寸输出，`wav.write` 定尺寸 `44 + data + pad`，三个 UTF-8 编码器以
  字符数作下界预留；各处输出字节不变，动的是峰值内存。
- **未用的 std 导入只拖依赖保有的字符串字面量，不拖代码** —— tree-
  shaking 法则成立，但无调用的 `import "hash.rho";` 保有 hash 对 `text`
  字面量池的牵拉（长出 `text.utf8Push` 依赖的三个模块每未用导入约
  +0.3 KB）。
- **std 说着它发行的惯用语** —— `?` 分支、推迟初始化、
  直接返回、json 的 parseLit 坍缩进它为之而建的元数重载；六个出生以来
  零消费者的 `pub` 函数移除（`ini` 的 `sectionCount`/`keyCount`/
  `sectionNameBytes`、`props` 的 `genU32`/`genI64`、`time` 的
  `wholeSeconds`）。
- **内建构造器规格住进 `builtins-doc.ts`**，与它们所记载的函数与方法表
  并肩——语言服务器的本地副本移除，补全、hover 与渲染的 API 参考因此
  不可能漂移分离。
- **`rho build --dts` 与 `rho package` 不再跳过仅导入模块** —— 边界任一
  侧声明了什么就写（ABI 的导入表描述宿主作者需要的类型化 `RhoImports`
  接口）；两侧皆无的模块仍跳过。
- **类型检查器的消息说用户的话** —— 块诊断点名其上下文
  （`else branch: expected 'i32', found 'string'`）、不可变赋值给出具体
  改写（`change its declaration to 'let mut x'`）、非穷尽 match 携带
  `'_ =>;` 提示，非枚举上的 `Name.Variant` 解释 `.` 法则。消息码、
  span 与严重度未动。
- **两个优化器 pass 加入后端** —— 归纳地址强度削减（每位点一个 i32
  地址寄存器，架在仿形 `m * i + R` 上，起始值必须支配循环）与批量填充
  （新鲜分配加均匀字节计数 push 循环改写为一条以单次 `memory.fill` 涂
  数据的 `__rho_*_fill_new` 助手）。luma 对 Rust 2.88 → 2.68x，内存增长
  344 → 129 页。
- **`Array[byte]` 改为按字节紧排（rho ABI 版本 3）** —— 元素 i 住在
  data + i，每元素一字节——`Bytes` 一向的布局；元素访问展开为
  `i32.load8_u`/`i32.store8`，无下标缩放；字节数组携带自己的处置标签；
  经字节数组的存储保值的低八位，规划器因此消去馈入的掩码与转换。边界
  ABI 随布局变更：`rho_abi_alloc` kind 3 分配 `max(len, 4)` 个按字节紧排
  槽，web glue 的 `Array[byte]` 结果与视图以 `Uint8Array` 而非
  `Uint32Array` 返回。内核效应：luma 的字节数组内存增长降 4 倍。
- **循环不变提升接受含边界已消去存储的循环** —— 消去把存储改名到带
  `elided` 旗标的 `*_unchecked` 孪生；提升现在把消去位点与用户可见的
  `setUnchecked` 内建区分开并提升其接收者数据指针，因为已证在界的存储
  写元素数据、绝不写头。
- **RC 插入 pass 把拥有的操作数临时收编进借用孪生运行时调用** —— 实参
  是调用结果、静态字符串或拼接临时的双堆操作数调用（字符串相等、
  `str.len`、数组 push）如今乘借用孪生，以一次显式调用后 drop 取代拥有
  孪生函数体做过的一次。五个白盒形状探针钉住这些消去的发布形态（回退某条消去的
  回归即使程序照常干净运行也会变红）。
- **`@play-rho/vite-plugin` 变得可发布** —— `private` 旗标移除，新的
  发布门（`tools/publish.test.mjs`）打包全部五个公共包并审计 tarball
  （只有 dist 输出、README 与 LICENSE 随行；`workspace:^` 范围替换后
  出现；每个 `exports`/`bin` 目标都在归档内存在）。
- **字符串与字节缓冲跨越导出边界（rho_abi 版本 2）** —— `pub fn` 导出
  在标量之旁接受 `string`、`Bytes` 与 `Array[byte]` 参数与结果（结构体、
  更宽数组、映射与 `char` 留在外面；extern 保持其仅标量规则）。每个富值
  是一条 wasm i32——堆对象指针——长度在 +12 的对象头里。宿主以新导出的
  `rho_abi_alloc(len, kind)` 构建参数、以 `rho_abi_free(ptr)` 释放结果
  ——从不调用就泄漏，泄漏显现在 `__rho_live_objects` 里。两个助手只在
  某导出需要它们时导出。
- **`rho build --web` 在模块旁写一个 JS glue** —— 一个 async
  `load(source, options?)` 解析为每导出一方法（外加 `liveObjects()` 泄漏
  计数器）的对象，配一个 `.d.ts`。glue 在任何东西跨越之前强制边界——
  每个参数以点名函数与参数的 `TypeError` 验证（错调用绝不可能陷阱模块）、
  分配前缓冲长度有界——并以模块声明的恰好那些导入实例化（库则一无所有，
  程序配 WASI shim，hook 构建配 `rho.oom`，extern 对经 `options.imports`）。
  声明路径上 `--web` 取代 `--dts`。
- **TypeScript 声明从模块的 `rho_abi` 节生成** —— `rho build --dts`
  （或 `[build] dts = true`）把声明写到模块旁：按标量映射（i32/f32/f64/
  byte 到 `number`，i64 到 `bigint`，bool 到 `boolean`）每导出一条
  `export declare function`。输出确定性，套件对它真跑
  `tsc --noEmit --strict`。
- **元素访问原位发射** —— Array/Bytes 的 get/set 与集合 len 函数体在
  每个调用点展开，取代运行时助手调用，同一决策喂给按需纳入集。发射的
  模块缩小（fir 3793 → 3477 字节），热循环在 Liftoff 层跑得更快；语义
  逐位保留。
- **预算下的用户函数内联** —— 新 pass 内联对小的非递归函数的直接调用
  （30 条指令函数体预算、每调用方上限、全局预算）。每个位点成为区域，
  被内联被调用者的局部恰在独立调用帧原有的生存期死去；多位点调用方以
  字节换帧。
- **三条引用计数消去收拢字符串重循环与借用接收者机制之间的差距** ——
  `string.len()` 拿到借用孪生；堆操作数上的 `==` 双侧借用（一条
  `rho_str_eq_borrow` 调用）；消费调用后零剩余提及的堆局部直接传递而不
  再 dup 后 drop（点名 weak 函数的模块关闭此门）。10k 迭代构建+读循环里
  的发射调用位点从 12 降到 8。
- **match 不可达分析对常见字面量分发情形按分支数线性** —— 模式折叠为
  按形状的状态，取代逐臂两两扫描；警告、措辞、span 与边缘情形结果不变，
  2000 臂 match 编译快约 2.3 倍。
- **playground 编辑器换成 CodeMirror 6，网站说两种语言** —— 行号、活动
  行、历史、括号匹配与自动缩进，分析服务架在扩展之后（补全、hover、lint
  波浪线、出现标记、F2 重命名）；全部 chrome 与页面文案住在一个英文与
  简体中文的双语词典里（`data-i18n` 属性，选择存入 localStorage，两种
  语言共享一个 URL）。
- **README 跟上新表面** —— Status 节记载完整陷阱记录表面连同边界消去
  与 unchecked 逃生口，以及浮点指令表面；Written-in-rho 节如今以标准库
  打头。
- **文档讲真话** —— 每一条计划项的文档状态都说出真实状态；陈旧散文随之
  而去（README 的 std 表、残留的"production"拼法、LSP 段落、spec 的 zh
  镜像）。
- **导入表面法则陈述在故事出售之处，一程序各宿主的主张是测出来的** ——
  一趟自根起的可达性行走决定每条导入行（`proc_exit` 绝不入库构建、可达
  打印/读取配 `fd_write`/`fd_read`、`rho.oom` 仅 hook 构建且分配可达、
  `rho_clock.*` 仅对可达时钟 extern、调用真触达的每个 extern 一条）；
  "库构建完全没有 WASI 导入"的错误主张被治愈；一个多单元程序编译一次，
  其导入集逐名比对，同一批字节在 `rho run` 内建时钟、`--extern`、
  node:wasi、站点运行 worker 与裸 `instantiateRho` 嵌入者之下答出相同
  输出。
- **std 参考拿到每单元一页，并停止外链 GitHub 取源** —— `/std` 如今是
  索引（每单元一卡），每卡链接构建期生成的 `/std/<unit>` 参考页（对该
  单元源跑 `rho doc` 的输出）：每个 `pub fn` 带精确源签名、结构体/枚举/
  trait 形状、impl 块，以及封顶折叠面板里的单元完整源码。GitHub 源链接
  从 std 与 api 生成器自身移除，因此不可能回来；每单元页乘自己的惰性
  路由块。
- **拼写错误配得上一句建议：检查器拒绝的每个名字表面都有 did-you-mean**
  —— 当拼错的标识符就落在程序声明过的名字旁边时，诊断现在会说出用户想
  写的大概率是什么，而且每个表面都是同一副嗓音：`undefined variable
  'coutn' — did you mean 'count'?`、`undefined function 'computeTotl' —
  did you mean 'computeTotal'?`、`struct 'Point' has no field 'xx' — did
  you mean 'x'?`（字段读、字段写、结构体字面量）、`type 'Array[i32]' has
  no method 'pushh' — did you mean 'push'?`（用户 impl 表面加上
  `rho doc --builtins` 渲染的内建方法表）、`enum 'Color' has no variant
  'Reed' — did you mean 'Red'?`（值与模式两个位置）、`unknown type
  'String' — did you mean 'string'?`，同样的从句也落在 unknown enum、
  unknown struct 和赋值目标行走的 undefined variable 上。法则是同一个
  辅助函数（`closestName`，受限 Damerau-Levenshtein——一次换位算一编辑，
  `coutn` 距 `count` 一编辑）：一编辑永远足够近，两编辑只给六字母及以上的
  名字（`make` 不得读成 `main`），距离永远不超过写出的名字自身的长度，
  且胜者必须唯一——平手或远距的错字保留原样消息，建议说出的是治法，
  绝不是猜测。LSP 的重命名 quickfix 在自己的候选计算旁接受编译器的从句
  （两条法则对修复的看法一致），因此编辑器的修复在消息带上从句之后照常
  触发。钉子：`packages/compiler/test/diagnostics-quality.test.ts` 的
  did-you-mean 一节（每个表面、无误提示对照组——`total`、`bogus`、
  `zed`、`fibbonacci`——以及短名法则：`xx` 建议 `x`，单字母错字什么也
  不建议）。
- **一个根因一份报告：读起来像一堵墙的级联如今各自归因** —— 五种把一个
  错误雪崩成多条诊断的形状，如今报出根因，对跟随者保持沉默（或诚实）。
  `let` 后面跟了非名字（`let 5 = 3;`）曾在同一批 token 上报四条解析
  错误；缺失的名字就是全部错误，解析器把读不下去的余部跳到 `;` 为止，
  只剩一份报告。字段访问的名字解析器读不出来（`p.` 后跟 `}`）曾在其
  期望错误之后跟上 `struct 'S' has no field '<error>'`——恢复占位符如今
  是共享的 `RECOVERY_NAME`，检查器静默解析它，绝不出现在面向用户的
  消息里（字段读、字段写、变体模式）。impl 里的 `mut fn bump(self)` 曾
  雪崩成体内每次写操作的 `cannot assign to field of immutable variable
  'self'`——恢复如今尊重写下的意图（接收器按 `fn` 前那个 `mut` 声明的
  `mut self` 解析），唯一的一条错误教拼法：`a mutating method is
  spelled on its receiver: write 'fn bump(mut self)'`。穿过失败导入的
  使用（`import "vec.rho";` 未解析后的 `vec.sum(...)`）曾在点名该导入
  的 E0211 之后再报一次 `unknown enum 'vec'`——驱动器记下失败导入的
  模块名并将其限定使用置空（E0212 的歧义导入同样）。同一次审计还带来
  两个诚实报告的修复：拼错的 match 臂变体（`Reed` 误作 `Red`）曾把其后
  的臂警告为不可达，还把 match 伪造成已穷尽（恢复通配符被读作全覆盖）
  ——它如今什么也不断言，穷尽性错误说出真正缺失的变体，虚假的不可达
  警告不再触发；未终止的块注释或字符串把其解析跟随者标记为
  `downstream`（截断之后的每个 token 都在用户没闭合的构造里——因果
  已证），因此 `rho check` 的计数读作 `3 errors in 1 file (2 roots,
  1 downstream)` 而不是三堵墙。钉子遍布质量语料的单根因用例与级联归因
  describe。
- **`std/hash` 的定宽十六进制拼写变成 `std/hex` 之上一行** ——
  `u32Hex`/`u64Hex` 重写为 `hex.encodeI32(v, 8, false)` /
  `hex.encodeI64(v, 16, false)`：与过去打印的完全相同的数字——八位、
  十六位小写十六进制，最高位在前——如今由 hex 1.2.0 起拥有半字节循环
  的那个家来拼（32 位位型不会宽过八位，所以宽度下限总是恰好回答摘要
  宽度；64 位位型在十六位上同理）。输出逐字节相同，hash 驱动如今钉住
  两种拼写在各角落值上一致——零、一、全一的视图、两个符号位，以及
  摘要形状的取值。名字为兼容保留（摘要调用者照旧拼写）；单元升到
  1.2.0，审计行与文档段写明包装形态。

### 弃用

- **`json.bytesEqual` / `json.bytesCompare` 弃用；语言自己的 `Bytes`
  运算符才是等值与序的拼法** —— 自 `Bytes` 获得全序以来，两个函数
  承载的法则就归内建所有：`==`/`!=` 是逐字节结构等值（先比长度再逐
  字节走，容量与构造历史不参与），`<` 及其同侪是按无符号字节的字典
  序、前缀并列时短者在前——正是两个辅助函数给出的答案，所以运算符
  调用点既不需要这个函数也不需要导入。按 spec/versions.md 的弃用法
  则执行：两段文档各长出 `# Deprecated` 一节、点名运算符为替代，单元
  自己的成员走查（键的二分查找、等值走查器、排序构造）直接读运算符，
  两个函数保持可用——每个现有调用者照旧编译。执行弃用的 minor 是
  json 1.4.0，最早可移除的版本是 1.5.0。编译器的弃用 lint（W0202）
  如今只看见旧式裸构造器内建，所以对这两个函数而言，文档标记与本条
  目就是警告面。

### 修复

- **指向真实模块的错误 `.` 路径用错误的种类指责模块——模块头上报
  `unknown enum 'vec'`，`unknown type 'vec.Point'` 不带任何治愈，而
  模式里的 `vec.Red` 会声称缺少一个文件里早已存在的 import** ——
  命名缺失项的解析行如今先问这个名字到底是什么，再叫它未知。头是
  构建中真实模块的 `.` 路径（`vec.Point`、`vec.Wrong.Red`、结构
  字面量 `vec.Wrong { … }`）不再把模块拉进责任：诊断说出模块缺什么
  —— `module 'vec' has no type 'Point'`、`module 'vec' has no enum
  'Wrong'`、`module 'vec' has no struct 'Wrong'` —— did-you-mean 在
  该模块自己的名字池上运行，并回答用户可以直接粘贴的完整路径
  （`vec.Iten` 建议 `vec.Item`）；尾段存在但种类不对时直说
  （`'vec.helper' is a function, not a type`）。跳过类型层级的模式
  （`vec.Red`）如今说明头是模块，并在恰好一个枚举承载该变体时点名
  （`'vec' is a module, not an enum: the variant lives at
  'vec.Color.Red'`）——取代了那条在其最常触发的场景里本来就是假
  话的遗忘 import 措辞：import 早已在场。出现在类型或结构位置的裸模
  块名直说身份（`'vec' is a module, not a type`、`'vec' is a module,
  not a struct`），同样的诚实也抵达非模块的限定符：结构或 trait 被
  写在枚举位置（`'Point' is a struct, not an enum`），枚举被按结构字
  面量构建（`'Color' is an enum, not a struct`）。没有任何表应答的头
  保持平白措辞——`unknown enum 'Widget'`、`unknown type
  'nosuch.Point'`——拼写错误得不到模块故事，make/main 的铁律在新
  池上依旧成立（没有一个编辑距离之邻的短尾段得不到 did-you-mean）。
  E 码与 span 不变；编译器的 diagnostics-quality 语料钉住每一条新行，
  包括反假提示的对照。

- **内置方法的悬停只要文档活在所链接的内置函数上，就只显示光杆签名——
  `charAt` 与 `getOr`（连同 24 个兄弟）悬停无声，而切片视图和定长数组
  的方法干脆悬停不出** —— builtins-doc 表用两种方式拼写一个方法：带
  自己的 `documentation` 文本，或者带一个 `builtin` 链接指向承载契约的
  `RHO_BUILTIN_FUNCTIONS` 条目（这套单表设计让 `rho doc --builtins`、
  网站的 API 参考和编辑器按构造保持一致）。补全路径会解析链接；悬停
  路径与签名帮助却只读原始 spec 的 `documentation` 字段，于是 26 个链
  接条目——string、Map、Set 的全部方法，外加 Array 与 Bytes 的
  `push`/`pop`/`get`/`set`/`len`——只渲染签名，契约不见踪影，
  `s.charAt` 与 `m.getOr` 都在其中。悬停的接收者分发还把两个表面拼错
  了：切片的方法按显示拼写查找，而接收者 kind 里根本没有这个拼写；定
  长数组则完全无名可查——`sl.len`、`sl.getUnchecked`、`sl.setUnchecked`
  与 `f.toArray` 悬停为 null，签名帮助同样没有切片与定长数组分支。修
  复是一条导出的法则：builtins-doc.ts 现在导出
  `resolveMethodDocumentation`（聚合渲染表在导入时早已强制的那次解
  析），编辑器的四个原始表消费者——方法悬停、数值方法悬停、点后补
  全、签名帮助——都经由它解析；表查找在接受显示拼写之外也接受接收者
  kind，签名帮助补上切片与定长数组分支（`sl.len` 保留其既有的字段悬
  停——视图长度是组成员读取——契约由签名帮助承载）。内置方法的悬停
  从此像 std 函数一样讲清契约，与 `rho doc --builtins` 渲染的一字不
  差；`getOr` 的悬停带着变更日志记载的法则（`m.get(k).unwrapOr(fb)`
  形状、回退值即刻求值、接收者保值不动），用的正是 spec 自己的声口。
  钉子：编译器新增的 `builtins-doc.test.ts` 要求每个函数、类型、方法、
  构造糖与 trait 条目都带着解析得到、非空的契约，并复核双向的表面法
  则（拼出的每个调用按其拼出的元数编译通过，多过一个参数被拒，任何
  表都没有的名字被拒）；LSP 新增的 `builtin-method-docs.test.ts` 为每
  个方法开一份文档——共 121 份——只要悬停或签名帮助缺了解析出的文本
  就失败，`charAt` 与 `getOr` 一字不差地钉死。

- **`rho fmt` 会改坏每一个值里带 `${` 的字符串字面量——`\${` 转义打印
  时丢了反斜杠，格式化后的源码被重新词法成插值字符串，变成了另一个
  程序** —— 打印器从字面量的运行时值重新拼写它，为 `\`、`"`、引号和
  控制字符写了转义，却没有为美元号写：源码 `"a\${b}"`（把 `${b}` 保留
  为文本的转义）回来时成了 `"a${b}"`，而词法分析器把它读成对 `b` 的
  插值。重新拼出的插值体碰巧能解析成表达式时，输出会静默穿过安全网
  （解析干净、注释俱在）；不能时——比如 `${}`——重解析失败，
  `formatResult` 以"绝不丢注释"的拒绝作答，把整份文件算在完全可放置
  的注释头上。修复是打印器里的一条子句：紧挨在 `{` 之前的 `$` 拼写为
  `\${`（后面不带花括号的光杆 `$` 重新词法时是文本，保持不转义），
  转义自此往返不变——对这样的源码 `rho fmt` 是空操作。formatter 套件
  端到端钉住这个形状（可放置的注释保留、AST 不变、格式化输出经
  `instantiateRho` 编译并运行到与原程序相同的 stdout），strings 套件
  钉住该转义拼出的编译层法则：`"a\${b}"` 编译通过，其运行时值就是
  `a${b}` 这五个字符。

- **`time.isNegative` 把每个正的亚秒时长读成负数——负载下的时钟钉
  测试闪失，根因查明并修复** —— 文档写的是"严格早于零"，但函数体在
  `seconds == 0 && nanos > 0` 时回答 true，而这在规范形里（符号只活在
  秒上，纳秒恒为 `0..1e9-1`）恰恰是严格为正的亚秒时长：`ofMillis(3)`
  是"负数"，`0s + 1ns` 也是"负数"。这一条比错了符号；正确的法则是
  `d.seconds < 0 || d.seconds == 0 && d.nanos < 0`。为什么需要复现器才
  找得到：std/clock 的钉子"since nonnegative"曾在一次重负载的套件运行
  中失败过一次，最可疑的机制——宿主单调时钟倒退——并不是真相。复现器
  （循环编译加运行时钟驱动，十二个 CPU 燃烧进程占满机器）抓到该行在
  约 0.5% 的运行里答 false，而每一次插桩读取都保持单调——约 1e9 次
  `performance.now()` 调用（负载与空闲）零倒退，对 `mach_absolute_time`、
  `CLOCK_MONOTONIC`、`CLOCK_MONOTONIC_RAW` 的 C 探针同样零倒退，且每个
  失败运行携带的测量跨度都是正的：`clock.since(t2)` 截断到整毫秒，
  任何落在 `[1ms, 1s)` 的跨度都会构建出一个正的亚秒 Duration，踩中
  这个 bug，让钉子的 `isNegative(...) == false` 答出 false。空闲机器
  在那里多半不足 1 ms（跨度截断成零 Duration，bug 碰不到它——空闲
  运行失败率约 0.25%，负载约 0.5%，每次失败的跨度都在 1.4 ms 到
  11 ms 之间）。time 驱动现在用代码钉住诚实的法则——手工构建的
  `0s + 1ns` 不是负数，`ofMillis(999)` 不是，`-1ms`（规范形
  `-1s + 999ms` 的拆分）是——时钟钉子原文不动，在任何负载下都确定。
  单元升到 1.2.1，版本审计法则给"静默错误答案"的修正补丁号。

- **rholex——rho 写的演示词法分析器——接受 `\uXXXX` 与 `\u{...}` 字符串
  和字符转义**——这是编译器词法分析器接受的 unicode 转义形式，其中花括
  号形式正是 `rho fmt` 规范化控制字符 `\xNN` 转义时写出的形状；演示词法
  器过去把它们报成 "unknown escape sequence"，于是任何携带这种转义的
  formatter 规范源码都过不了该工具的零诊断语料法。扫描器现在照搬编译器
  的定律与诊断原文：`\uXXXX` 恰好四位十六进制、`\u{...}` 一到六位且必须
  命名一个 Unicode 标量值、代理区与超出 U+10FFFF 的范围诊断逐字一致，
  恢复位置也与编译器相同（扫描从破坏该转义的字符继续，token 仍然扫到
  自己的收尾）。`demo/tools/rholex/rholex.test.rho` 新增十个 fixture，
  钉住两种合法形式与每种畸形形状渲染出的诊断；对仓库源码的语料法重新
  全绿。
- **rho 扩展的命令面板、它的死终端，以及假装重启就能生效的设置** ——
  一次面向生产可用的 VS Code 扩展清理，每条修复都在真实套件里驱动过。
  面板把每条命令拼了两遍（`rho: rho: Build Project`）：标题内嵌了
  `rho:` 前缀，而 `rho` 分类本身就会渲染它——标题去掉前缀，每条命令都
  带 category，`rho.restartServer` 也补上它缺失的那个。`rho: Show
  Toolchain Menu` 与 `rho.showInstallHelp` 过去只由状态栏注册，关掉
  `rho.statusBar.enabled` 后面板里就躺着一条点了答 "command not found"
  的菜单命令——两者现在都在激活时无条件注册（菜单必须在不显示状态栏
  时也能应答；测试把注册集合与 manifest 双向钉死）。把任务命令指向一
  个缺失的 CLI，会启动一个死在终端里的任务，只留一句光秃秃的
  "command not found"，毫无可操作性——命令现在先经共享缓存探针，改弹
  故障排查对话框，且每命令的拒收文案覆盖全部五个子命令（在旧三条旁边
  补上 `nothing to check`、`nothing to format`）。另有两条设置谎报了生
  效时机：`rho.lsp.changeDebounceMs` 每个客户端只读一次，README 里
  「改完 rho.lsp.* 重启即可」的承诺对它是空话（现在每次服务器启动都重
  建防抖器，测试以 5 ms 窗口重启并观察冲刷来钉住它），`rho.statusBar.enabled`
  的描述则明说「窗口重载后生效」，不再沉默。`rho: Restart Language
  Server` 在进度通知下运行（握手是最慢的一步，点击该有反馈），快捷修
  复提供器也声明自己的 `quickfix` 种类，让编辑器无需调用即可过滤。
- **归纳变量的冻结副本不再让强度寄存器走查** ——
  `reduceInductionAddresses`（`packages/compiler/src/strength.ts`）解析站
  点索引时曾把穿过归纳变量单写副本的链当作活别名：循环前 `let j = i`、
  循环内 `a.get(j)`，寄存器就按归纳变量的步率走查，程序读 a[1]、a[2]、
  a[3] 而它本该读三次 a[1]（60 而非 30）；组合索引里的冻结基底（循环前
  `let base = i`、循环内 `a.get(base + i)`）则把基底折进活归纳变量，越
  过真实下标去读（60 而非 90）。resolve 现在知道循环包含哪些指令表：表
  之外的副本生产者只在循环前执行一次，它写的局部是归纳变量入口值的冻
  结快照——站点下标永不步进，寄存器拒绝它，逐次寻址保持原样；表之内
  的副本每次迭代都重读来源，与从前一样保持活跃，所以共享走查器的形态
  寄存器一个不少。`tools/claimcheck.mjs` 里三根探针钉住这条法则：
  `opt/strength-frozen-copy-refused`（冻结站点程序回答 30）、
  `opt/strength-frozen-base-value`（冻结基底组合回答 90）与
  `opt/strength-frozen-base-irshape`（组合的寄存器仍然点火——拒绝型退
  化只会悄悄变慢，不会出错）。
- **`rho check <file>` 按其项目使用文件的方式检查它** —— 在多文件项目里点
  名一个模块曾套用单文件法则而误报：库文件的 `pub struct`/`pub enum` 以
  E0201（「'pub' …… 尚不支持」）拒绝，其富类型的 `pub fn` 以导出形状拒
  绝，因为单文件就是程序，程序的导出必须 ABI 安全。文件实参如今在它自己
  项目的上下文中检查（文件上方以同一条回溯找到 rho.toml，与每个感知
  manifest 的命令一致）：入口与 `*.test.rho` 按它们的本来身份——程序——
  检查：根法则，manifest 的 `[dependencies]` 为其导入寻路；其余任何文件按
  项目的模块检查，恰如一次导入它的编译方式：`pub` 保持模块的公共表面记
  号，导出法则不适用，导入经 manifest 的依赖图寻路——于是库模块在开发中
  途、尚无任何导入之前即可干净检查。项目目录形状仍检查入口的导入闭包；点
  名文件正是入口永远走不到的模块获得检查的方式。项目之外的文件保持根法则
  不变，真实的类型错误仍以其自身的定位诊断失败，`.wasm` 拒绝照旧。
  `packages/cli/test/project.test.mjs` 的五个钉子（"rho check's
  file-argument shapes"）经真实 CLI 驱动这些形状；`rho help check` 与
  README 的 Projects 节陈述这条法则。
- **生成的 glue 的 WASI shim 执行跨距法则** —— 每个 `rho build --web`
  消费方带走 的 shim 曾完全不做 iovec 校验：谎报表指针把宿主 RangeError
  抛进嵌入方应用，一个谎报跨距按声明解码任意内容（一组 40/0xfffffff0 解
  出 65,496 个垃圾字符）并回答 errno 0。生成的 `fd_write` 现在在水槽见
  到字节之前检查表、计数、结果指针与每个跨距，生成的 `fd_read` 在第一次
  读取前预检查全部跨距——同一法则，errno 8，无宿主异常，谎报零解码。
- **`fd_read` 的跨距法则字面上做到了「任何字节移动之前」** —— 校验预检查
  现在在第一次读取之前走完每一个 iovec 条目（进程内 shim 与 CLI 字节模式
  shim 一致），后条目里的谎报不再让前面的诚实跨距失去输入或字节：被拒绝
  的调用让来源流与模块内存保持原样（此前，诚实的第一跨距会读取并写入，
  且若它耗尽来源，谎报永远走不到——调用以部分写入答 0）。填充循环保留
  自己的逐跨距检查：自重叠表里前一个跨距的写入可能覆盖后面的条目，每次
  写都仍以它实际使用的值为界。
- **演练场的代码面板重新成为主角** —— 两个输出面板曾按内容高度优先占位
  （flex `0 1 auto`、无封顶），一次多行输出的运行把编辑器挤到 1440×900 下
  811px 列高里的 225px，笔记本窗口更是直接压到 140px 地板；现在每个输出
  面板封顶列高的 24%（超长输出在自身内部滚动），编辑器地板提到 280px，
  应用框架加宽到 1360px。无头 Chrome 实测桌面、笔记本、手机三档：
  280×842、280×673、440×358，框架居中。
- **格式化器不再把数字字面量的字段访问融成浮点** —— 打印 `1 . 0`（字面
  量的元组元素访问）曾无条件输出 `obj.field`，两个 token 重新词法化成单
  个浮点 `1.0`，`rho fmt` 改变了程序语义；赋值目标拼法下错乱的输出无法
  重解析，整个文件回退不动。打印器现在在唯一的「词法扫描吸收点+数字」
  形状输出 `1. 0`（点后带空格）；其余兄弟 token 对都不可融合。
- **计数法则不再放循环计数器越过它的界** —— 步进后位（`i += 1` 在主体
  最后一次使用之后）或嵌套 `while` 内的计数器写会解锁被重命名的界，越界
  索引读unchecked运行（语言契约要陷阱的地方静默答出一个值）。步进前法
  则恢复检查：最后一次步进之后的每个位保留检查，藏在嵌套循环里的步进
  拒绝重命名。依赖静默读的程序本就非法；程序如今在契约一直说到的地方
  陷阱。
- **wav 读取器现在拒绝法则一直拒绝的东西** —— `data` 块之后的未知块按
  冒犯块 ID 报 `trailing chunk`，格式块已知但 `data` 未到时的未知块报
  `bad chunk order`；这条严格性在单元头部写了两遍，块循环却在任何位置
  跳过未知块，样本后带元数据块（ffmpeg 的 `LIST`）的文件会被静默读入。
  `std/hyphen` 的头部与 docstring 也改成真实法则 —— 词按最大字母连串在
  词内偏移处断连字（TeX 验证过的行为）—— 而不是声称纯 a-z 词回答空表。
- **轻 `=>` 闭包如今在多候选重载调用处读取其参数类型** —— 重载集的闭包
  实参曾在考虑任何候选之前按无上下文检查，于是必然撞上 E0207 之墙；它
  如今推迟，接受 fn 参数合其元数的成员，并在胜出成员的 fn 类型下检查。
  每个实参在每条路径上仍恰检查一次。
- **格式化工具不再把转义拼法改写成裸控制字节** —— 拼出记载的 `'\0'`
  转义的源在格式化上是干净的，直到第一次 `rho fmt` 运行把字符本身重新
  发射出来（grep 视文件为二进制，diff 显示 `^@`）。打印机如今拼写词法器
  接受的：`\t`、`\r`、`\n` 与 `\0` 保持短形，其余每个 C0 控制取一般
  `\u{...}` 转义——值相同，每个向量保持逐字节精确。五个涉事文件全部
  治愈；仓库里不再有任何对 grep 而言是二进制的 rho 源。
- **`rho build --dts` 的声明不再对富值撒谎** —— raw 风味的导出侧行拼出
  JS 行（`greet(name: string)`），而 wasm 导出收的是一条 i32——堆指针
  ——tsc 于是愉快地类型检查了静默腐蚀的调用。每个非标量值恰在导出收
  指针之处拼 `number`；JS 行留在包装器真做转换的地方，即 `--web` glue 的
  声明里。
- **结构体字面量初始化按书写顺序求值** —— 记载的法则如今成立：降级曾按
  结构体字段声明序行走并按名拉取初始化，`P { y: f(), x: g(), ..base }`
  于是先跑 `g()`。修法先把书写列表求值进临时；base 仍在全部列出初始化
  之后求值。
- **裸枚举变体构造器不再跨单元互相劫持** —— 检查器的门曾让类型体位置
  提及 Option 的第一个单元翻转整个项目的解析模式，于是其他每个单元的裸
  `Some(bytes)` 编译失败。如今只有用户 fn 或用户枚举的变体遮蔽内建
  兜底；裸构造器处处按期望类型解析。
- **格式化工具的宽度法则在深嵌套代码上可能花掉近乎永远的时间** —— 平铺
  尝试为量首行而重渲染整个语句子树，深巢上付出 2^(k − 深度) 次渲染
  （100 层 `if` 链挂死）。渲染如今做了记忆化；输出不变（对全部受跟踪
  `.rho` 文件的同一性检查逐字节相同），该种子 100 层深的源如今约 2 ms
  格式化完成。
- **编译器 fuzz 从未学会语料库的时钟 extern** —— 带 `extern "rho_clock"`
  声明的被变异模块死于引擎的缺失导入错误；运行器如今为声明该对的模块
  绑定确定性的常数时钟，保持非确定性 oracle 的意义。
- **csvjson 套件的 UTF-8 解码器测试重新运行、不再跳过** —— 端到端
  钉住干净路径；别处幸存的陈旧"what readLine produces"话音一并退役。
- **临时局部合并 pass 的读取枚举漏了 V128 落地加入的三个 SIMD IR 种类**
  —— 一个带一条计数读取与一条 SIMD 读取的临时可能折叠其唯一的计数读者，
  把 SIMD 读取搁浅在永不写入的局部上（一次改写之遥的误编译类）；两个
  开关如今都携带这些种类，开启合并后 fir 的墙降约 46%。
- **WASI interop 探针的 `rho_abi` 钉子在复合边界把格式升到版本 5 之后仍
  点名版本 4** —— 钉子如今读编译器实际发射的版本，探针全部回绿。
- **语言服务器的缺失导入 quickfix 不再把工具链内建 `std` 当建议根** ——
  它的通用名字（normalize、trim、sort 等）拒绝了每个与其相撞的一答案
  建议；显式 std 导入照旧精确解析。
- **重命名、高亮、hover 与定义如今看见字符串插值内的标识符读取** ——
  `"${x}"` 折叠为一条词法 token，出现行走从不深入字面量的解析部分，于是
  重命名插值里使用的绑定会把旧名留在字符串里、重命名后的程序编译失败。
- **内建参考打印过一个编译不了的拼法** —— `string.intoBytes(s)` 被记载
  为限定调用，而检查器的限定调用兜底只覆盖 `from_bytes` 一对；兜底如今
  也覆盖 `intoBytes`。
- **四个复杂度与栈安全修复** —— 结构体字面量字段匹配是 O(F^2)（16,000
  字段字面量：752 ms → 68 ms）；单态化队列以 `Array.prototype.shift` 排
  空（O(I^2)）；内联器的 transformList 按嵌套递归（深降级 match 溢出 JS
  栈——如今携带 WalkFrame 模式，60,000 层深 IR 驱动通过）；字符串池的
  永生字面量以 spread push 拷贝，超出 V8 实参上限即抛（按 4096 字节分块；
  约 200 KB 字面量可编译）。
- **签名命名 `Self` 的 trait 之上的 `dyn Trait` 曾越过记载的对象安全
  规则解析**（`canBeTraitObject` 从未被调用），签名的 Self 随后在任何
  impl 之外以 `unknown type 'Self'` 失败；守卫如今在书写 `dyn` 之处触发，
  点名能用的界限。
- **边界检查消除 pass 按递归行走** —— 其循环分析在约 6,500 臂之上抛出；
  它如今携带 WalkFrame 模式，管线约一秒编译两万臂 match（实测上限约
  830,000 臂）。
- **模块的静态数据段必须装进初始页** —— 字面量池越过 64 KiB 便无法在
  默认构建下实例化。默认如今自动适配（初始页为
  max(1, ceil(heapStart/64 KiB))），显式 initial-pages 仍是契约：过小在
  编译期失败并点名所需页数。
- **十一条检查器与闭包断言从子串匹配升级为精确消息 + 代码钉**，每条都以
  先运行诊断的方式确认过。
- **多文件展平器如今像其他位置一样改写元组类型与元组字面量元素**，把
  std/bytesio 的先绑到局部再用的变通抬起。
- **四个 fuzz 挂具 bug 一直在静默遮蔽覆盖** —— 变异 worker 从未运行过
  （其运行器从父目录解析相对导入）；worker IPC 把 wasm 字节压平成普通
  JSON；触发 rho 某条已定义陷阱记录的被变异程序与击杀计时器竞速，被报为
  失败而不是弃跑；多文件生成器用了未导入的名字，每个多文件种子未计数
  即被拒。
- **语言服务器的 stdio 传输把单条成帧消息封顶在 10 MiB** —— 畸形或敌意
  的 `Content-Length` 头曾使解析器等待并缓冲整段声称的体；超长声称如今是
  一条同时点名声称长度与上限的可读解析错误，流在下一个头处重新同步。
- **客户端从未打开的文档的 `textDocument/didChange` 如今被忽略**，不再把
  其范围编辑对着空基底应用、发明编辑器从未显示过的文本；版本低于已存
  版本的变更同样被丢弃。
- **语言服务器的兜底签名打印机镜像书面声明** —— `[T, U]` 类型参数列表
  保留，未写的返回保持未写而不是发明的 `-> unit`；漂移守卫把两台签名
  打印机按到 std 每个顶层 fn 的字节相等上。
- **std/geom 的圆头帽啃进了描边** —— 帽的半圆弧曾沿反方向扫，圆头帽于是
  从带里啃掉一块而不是在端点之外补上一块（圆头帽必须严格盖过 butt）。
  修法沿段的前进方向扫；从来没有测试在开放路径上练过 Round 帽——这正是
  该 bug 在描边落地后幸存的原因。
- **调用结果上的方法 sugar 在调用的闭包实参只带风格警告时不再拒绝** ——
  重查关口曾按整诊断增量读闭包的检查，闭包参数上的 W0201 命名 lint（或
  体内的 W0202 弃用 lint）于是被当作脏检查：`iter.map(xs, fn(snake_x) =>
  snake_x * 2).sum()` 曾以 E0206「改为限定调用」提示失败，而写成限定的
  孪生 `iter.sum(iter.map(xs, fn(snake_x) => snake_x * 2))` 照常编译——
  非泛型调用接收者同样被拒，这正是它看似泛型 bug 的原因。关口如今只数
  错误（警告从不拒绝——风格 lint 不是拒绝，一次诊断一个根因框架早已写明
  的法则），最后两个未按键的警告（弃值的 `if`、不可达 match 臂）变成像
  W0201/W0202 一直那样的每处一条，带警告闭包的重查保持静默；检查加了错
  误的闭包仍被拒绝，其错误恰好开火一次。六个 method-sugar 测试与
  `sugar/generic-result-warning-closure` claimcheck 探针（+1，GREEN 582）
  钉住。

- **每一个 Object.prototype 成员名重新成为合法标识符** —— 词法器的关键
  字表曾架在普通对象上，`KEYWORDS["toString"]` 于是答出继承来的
  `Object.prototype.toString`，整类继承成员名（`toString`、`valueOf`、
  `constructor`、`hasOwnProperty`、`__proto__`……）全部被误lex成垃圾
  token 种类：`fn toString() -> i32 { 0 }` 以 `expected function name,
  found 'toString'` 被拒。该表如今架在空原型上，查找只答其字面自有键
  —— 每个 Object.prototype 成员名都按标识符lex，整类按构造死绝，而非
  逐一枚举。同一陷阱凡用户可控名字遇上普通对象表之处一并杀死：对原型
  名的泛型形用法（`toString[i32]`）曾把继承函数插值进 arity 诊断（如今
  是正当的 `unknown type 'toString'`，E0200 不变），名为 `toString` 的
  `rho_clock` extern 曾把 `Object.prototype.toString` 绑成时钟而不是保
  持未绑定、交给引擎按缺失导入点名拒绝（绑定法则不变，查找再也答不出
  原型成员）。真关键字照旧分类，关键字误用保持 E0100；诊断注册表分毫
  未动。编译器套件钉住整个键空间（`identifier-proto-names.test.ts` 把
  每个 Object.prototype 成员名都扫过词法器，并把这些名字当作函数、局
  部、结构体字段与 trait 方法跑通），宿主套件为时钟法则添了原型名钉，
  claimcheck 注册表新增 `proto/` 家族（`proto/fn-decl-call`、
  `proto/var-name-proto-key`）。

### 弃用

- **std/test 的自由函数检查——`suiteNew`、`failed`、`checked`、
  `report`、`exitCode`、`isTrue`、`eqBool`、`eqI32`、`eqI64`、`eqStr`、
  `eqBytes`、`eqF64` 与 `approx`** —— 穿线写法（`let s =
  test.eqI32(s, ...)`）早于 `mut self`；方法形态
  （`s.eqI32("label", want, got)`）是首选写法。按 spec/versions.md 的
  弃用法弃用：每个包装函数的 doc run 长出点名方法替代的
  `# Deprecated` 一节，且包装函数照常工作——各自在调用者的失败数组
  之上回答一个新套件对象，穿线写法因此保有其按视图计数的法则（在失
  败检查之前取下的套件值，经数组看得见失败、计数保持自己的），每个
  现有调用方照旧编译。弃用的 minor 是 test 1.1.0，最早可移除它们的
  版本是 1.2.0。编译器的弃用 lint（W0202）如今只看见旧的裸构造器内
  建函数，所以对这些函数而言，doc 标记与本条目就是警告面。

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
  - match 模式：或模式、分支守卫 `pat if cond => body`（守卫为假落到
    后面的分支；带守卫的分支从不算入穷尽性）、结构体模式（每个字段按
    名字列出，顺序任意；没有 `..` rest）、`i32`、`i64`、`byte` 与
    `char` 上的范围模式，以及对 `f32`/`f64` 被匹配值带字面量浮点模式的
    `match`（NaN 不匹配任何字面量；浮点与范围总需要通配分支）。
  - `trait` 与对具体类型的 `impl Trait for Type`、包括泛型在内的固有
    `impl` 块，以及编译期方法调用。
  - 泛型函数与泛型结构体/枚举类型参数上的 trait 界限，trait 表以 `+`
    分隔；对参数的方法调用静态分发到那个 impl——没有 vtable，没有
    动态分发。
  - 泛型函数的类型实参总从实参与注解推断；按实例化的类型检查；实例化
    深度守卫。
  - 闭包与函数类型：`fn(x: i32) -> i32 { ... }` 表达式，注解、结构体
    字段、枚举载荷与集合元素中的 `(A, B) -> R` 类型；裸函数名作值；
    捕获按值进行，唯一的例外是被捕获的 `let mut` 变量成为共享堆单元。
  - 方法值：`h.op` 求值为基于创建时接收者按值副本的函数值；堆接收者
    移动进方法值，原绑定变为不可用。
  - 可变捕获：被任何闭包捕获的 `let mut` 变量装箱为共享堆单元。闭包与
    外围函数都经该单元读写并观察彼此的写入；循环体内的声明每次迭代分配
    新鲜单元。
  - 内建 `Option[T]`、`Result[T, E]` 与 `?` 运算符。
  - 集合上的迭代：`for` 接受 `Set[T]`（进入循环时快照）与 `Bytes`；
    `Map.keys()` 与 `Map.values()` 返回快照数组。哈希表访问顺序是槽位
    顺序，因此未指定。
  - `Array[T]`；`Map[K, V]` 与 `Set[T]` 是带 `remove` 的哈希表，键（与
    Set 元素）限定为 `string`/`i32`/`i64`/`byte`/`char`/`bool`；
    `Bytes`；带 `weak_new` 与 `weak_upgrade` 的 `weak[T]`。
  - `+` 字符串拼接、基本类型的插值 `"${expr}"`、字符串相等与按字节的
    `.len()`。
  - 打印：`print`、`println`、`eprint` 与 `eprintln`，经 WASI preview1
    的 `fd_write`，最短可往返浮点格式化，无指数记法。
  - 输入：经 WASI preview1 `fd_read` 的 `read_line()`——每次调用一行
    stdin，换行（及其前的回车）被剥掉，输入结束为空字符串。
  - 多文件程序：`import "vector.rho";` 相对导入文件的目录拉入文件；
    文件词干命名模块，每个被导入的项都限定使用（`vector.Item`）。
    什么都不再导出——传递性的也不行；循环是点名链条的编译错误；根文件
    拥有 `main`。
  - 入口点被验证：`main` 不带参数并返回 `i32`、`i64` 或 `unit`；没有
    `main` 的模块仍作为库接受。
- **命令行**（`@play-rho/cli`）：`rho build`、`rho check`、`rho run`
  （在 Node.js 上，或带 `--wasmtime` 在 `wasmtime` 上）与 `rho fmt`。
  两条运行路径都以 `main()` 返回的状态退出（截断到 0..255），并把
  stdin 接到 `read_line()`。
- **语言服务器**（`@play-rho/lsp`）：经 stdio 的诊断、悬停、转到定义、
  补全与文档符号，无运行时依赖。
- **Playground**（`@play-rho/playground` 与网站）：在浏览器中编辑、运行
  与分享程序；程序在带时间限制的 worker 中运行，无尽循环无法冻住页面。
- **网站**（`@play-rho/site`）：着陆页与 playground，由 workflow 发布到
  GitHub Pages。
- **VS Code 扩展**（`@play-rho/vscode`）：语法高亮与语言服务器客户端。
  尚未发布到 Marketplace。
- **示例**（`examples/`）：展示程序集中一处，每个都由测试套件对照其
  `// expect:` 头声明的结果编译运行，并要求规范格式化。
- 经 `Cmp` 运算符 trait 实现用户类型上的顺序比较——
  `impl Cmp for V { fn cmp(self, other: V) -> i32 }` 提供 `<`、`<=`、`>`
  与 `>=`：`self` 排在 `other` 之前时方法返回负值，相持返回零，之后返回
  正值（`a < b` 即 `a.cmp(b) < 0`；运算符只读符号）。元组保持只有相等，
  基本类型保留其内建比较，固有 `cmp` 不满足运算符。
- 重载运算符类型上的复合赋值——`x += y` 降级为二元运算符的 impl 调用并
  把结果写回（与普通赋值相同的可变性法则；基本类型与字符串保留其内建
  快速路径；没有 impl 的用户类型得到指名道姓的诊断）。
- CLI 中的清单式项目——`rho.toml` 文件（`[package]` 带 `name`、
  `version`、`entry`），`rho build`、`rho run` 与 `rho test` 从工作目录
  向上查找找到它；清单解析器是小型内嵌的 TOML 子集，错误带位置。
- `rho init <dir>`（别名 `rho new`）搭建 hello-world 项目；它拒绝非空
  目录，除非 `--force`。
- `rho package` 写确定性归档（`target/package/<name>-<version>.zip`），
  内含编译好的模块、清单，以及恰好产出它的那些源码——相同源码的重复
  运行产出逐字节相同的 zip。
- `rho test` 与 `rho fmt` 的搜索跳过 `target/`。
- 字符串可被拆解：`for c in s`、`s.chars()`、`s.char_at(i)`（越界为
  `None`——绝不陷阱）与 `s.chars_count()`；解码处处适用同一条法则：
  每个无法加入良构 UTF-8 序列的字节产生一个 U+FFFD 并恰好消耗一个字节。
- `Bytes` 可作 `Map` 键与 `Set` 元素：按内容哈希与比较；它们可变——插入
  后仍被 push 的键只在旧内容之下保持可达。
- `rho test`：`// expect:` / `// expect-print:` 头部约定的测试运行器
  ——不带路径时发现每个 `*.test.rho`；退出状态仅在全部通过时为 0。
  `--wasmtime` 经外部 wasmtime 运行同样的检查（只有低字节内的值在那里
  可查）。
- `rho fmt` 接受任意数量的路径与目录；持有格式化工具无法安置的注释的
  文件保持原样并带警告——注释绝不会被丢弃；`--check` 在任一文件未
  格式化时退出 1。
- 自尾递归消除——递归调用全为尾调用的函数被改写为循环，N 次迭代的
  尾递归运行使用一个 Wasm 栈帧而不是 N 个；参数被闭包捕获或自调用处于
  非尾位置时，pass 按函数放弃（保留正确的普通递归）。
- playground 编辑器背后有语言服务器的分析——`@play-rho/lsp` 发布
  `./analysis` 入口（服务器的纯的、无 Node 的一半），
  `@play-rho/playground` 长出 `createLanguageService(api)`：补全、hover、
  文档符号与诊断，架在每个源文本一个的缓存分析 pass 上。
- playground 页面在编辑器旁显示文档大纲（函数、结构体、枚举、trait 与
  impl 块），由同一去抖检查 pass 刷新；点击条目在编辑器中选中声明的
  名字。
- `rho-lsp` 的重命名、引用与格式化——`textDocument/references`、
  `prepareRename`、`rename` 与 `formatting`；重命名是单文档的，必须
  移动的注释让文本保持原样。
- 用 rho 写的 JSON 工具，位于 `demo/`：产生带位置错误值的解析器、规范
  序列化器（成员按字节排序、最短可往返浮点）与结构相等——任何地方都
  没有递归，5,000 层深的文档可往返。
- 编辑器中的出现高亮与类型感知补全——`textDocument/documentHighlight`
  （读/写分类），`.` 之后的补全解析接收者类型并提供它真正拥有的。
- match 结构体模式接受 `..` rest 模式——`Point { x, .. }` 按命名字段的
  子集匹配；`.. name` 是编译错误，因为 rest 不能绑定；带 `..` 的结构体
  模式在每个被点名字段的模式覆盖其字段类型时计入穷尽性。
- VS Code 扩展在真实编辑器宿主内得到验证（`pnpm --filter rho smoke`，
  经 `RHO_VSCODE_SMOKE=1` 选择加入），无头套件覆盖服务器解析逻辑与经
  真实 stdio 帧的线协议。
- 内存耗尽契约陈述在运行时被文档化的地方并由测试钉住：每次分配都在它所
  启用的状态改变之前尝试，宿主异常结束 wasm 调用时不存在半变异的集合；
  被中止的实例不保留可恢复状态——重新实例化是唯一应对。
- 展示示例：`examples/13-trait-bounds.rho` 与 `examples/14-match-guards.rho`；
  另五个：`15-shared-captures`、`16-struct-patterns`、
  `17-sets-bytes-maps`、`18-read-line` 与 `19-tail-recursion`。

### 变更

- 被释放的堆块经尺寸分类的 free list 回收，而不是留给 bump 指针——
  churn 形状的程序以存活集合而不是累计分配量达峰；
  `__rho_live_objects` 继续计数已分配但尚未回收的块，退出时泄漏检查
  不变。
- 线性内存几何式增长（短缺的页加当前尺寸的一半），分配密集的循环以少数
  几个大步增长；峰值线性内存可能上升（实测探针上至多约 1.5 倍），换来
  花在增长上的时间大幅减少。
- 失败的内存增长是干净的运行时错误而不是裸陷阱：每个模块导入一个
  `rho.oom` 宿主函数，`instantiateRho` 以抛出 `RhoOOM("out of memory")`
  呈现它，`rho run` 打印 `out of memory` 并以状态 1 退出。
- 编译器构建模块实测更快，瞬态内存约省一半（二进制发射器写进倍增的
  `Uint8Array` 并用类型化写）。
- 字符串字面量是静态的永生池对象（dup/drop 对它们是无操作），字符串
  插值把各片段折叠为一次 n 元拼接，取代每步都分配的左折叠。
- 字符串哈希按字读取；哈希值变了——任何东西都不跨编译持久化。
- `Map` 与 `Set` 查找走真哈希表（开放寻址上的 FNV-1a 哈希），取代线性
  扫描。
- 浮点格式化产出可往返的最短十进制，从不用指数：`1.0` 打印为 `1`，
  `3.5` 为 `3.5`，`1e21` 展开每一位数字。
- `rho build` 创建其输出路径的目录；`rho fmt` 报告语法错误，而不是静默
  让文件保持原样。
- `rho run --wasmtime` 经生成的 `_start` 导出把模块作为 WASI 命令执行；
  两条运行路径都把 `main()` 的返回中继为进程退出状态（截断到 0..255；
  wasmtime 拒绝中继 126..255 的状态）。
- `Structs and traits` 展示（`examples/02`）比直接方法调用更进一步：
  `charge(p: dyn Payable)` 参数接受任何实现该 trait 的值。
- 四个公共包携带完整的 npm 元数据（MIT 许可、engines node >= 24、files
  白名单、`sideEffects: false`、发布前构建并测试的 `prepublishOnly`）；
  内部依赖使用 `workspace:^` 协议，打包时改写为已发布的 `^0.1.0` 范围。
- 动态分发：`dyn Trait` trait 对象——`expr as dyn Trait`（同样的上转型
  在带注解的绑定、赋值、实参、返回、字段与集合元素处隐式发生）把值装箱
  进携带 vtable 外加该值的堆对象；方法调用在运行时分发到具体 impl。
  0.1 不支持：向下转换、子 trait 上转型、装箱标量、trait 对象上的
  方法值。
- 元组：定长不可变乘积类型，写作 `(a, b)`，一切类型位置皆可；元素按
  位置（嵌套链包含在内），由 `let (a, b) = t` 解构并以元组模式匹配；
  `==`/`!=` 在每个元素类型支持相等时逐元素比较；没有单元素元组
  （`(x)` 就是 `x`）。
- 经十三个预定义 trait 的运算符重载：`Add`、`Sub`、`Mul`、`Div`、`Rem`、
  `Neg`、`BitAnd`、`BitOr`、`BitXor`、`Shl`、`Shr`、`Eq` 与 `Cmp`——
  运算符在编译期分发到 impl 的单态化方法；基本类型保留其内建运算符
  （面向基本类型的运算符 trait impl 被拒绝）。
- 直接对 `Map[K, V]` 的 `for`：`for (k, v) in m` 迭代进入循环时拍下的
  一整个表存活条目快照；体内变异映射是安全的，因为快照法则；访问顺序
  刻意未指定。
- LSP：元组元素访问补全其位置字段，悬停为 `(field) (i32, string).0: i32`，
  解构的 `let`/`for` 绑定带其元素类型出现在补全中。
- `examples/21-tuples-and-operators.rho`——元组解构、对 `Map` 的 `for` 与
  `Add`/`Eq` impl 的展示程序。
- 对编译器错误报告的全面诊断普查与质量 pass——每个诊断站点都被枚举，
  每条不同的消息都由测试演练并钉住，三处漂移的措辞被对齐；诊断上限：
  一个阶段在 100 条诊断后停止报告并附加一条 E0008 注记。
- 移除了两条不可达的诊断（"integer literal cannot use 'f32' suffix"
  与其 'f64' 孪生永远无法触发）；spec 长出"Diagnostics"附录。
- VS Code 扩展的包名改为 `rho`（publisher 为 `play-rho`，因此扩展 id 是
  `play-rho.rho`）——npm 作用域名曾泄漏进对 Marketplace 无效的扩展 id。

### 修复

- `rho fmt` 重写文件时丢掉每条注释——它现在保留注释，并在无法不移动地
  安置某条注释时让文件保持原样。
- `import` 声明被解析后静默忽略——检查器现在以消息拒绝它们。
- `rho run --wasmtime` 每次运行都把它的临时模块留在系统临时文件夹——
  现在在每条退出路径上都移除。
- Map 与 Set 查找每次查找泄漏一个堆引用，因为从不释放它们检查的键——
  程序再次以零存活对象结束。
- 返回 `unit` 的函数中的 `while` 循环跨迭代错误地失衡引用计数。
- `0byte` 字面量词法失败（`0b` 被读成二进制字面量前缀）；带类型后缀的
  整数字面量未按后缀做范围检查（`256byte` 与
  `9_223_372_036_854_775_808i64` 现在是编译错误）。
- CLI 静默忽略拼错或未知的标志——每个命令现在拒绝它们并点名接受的
  标志。
- i64 `main()` 的返回值被从 Node.js 退出状态中丢掉。
- VS Code 扩展的"Restart Language Server"命令破坏新会话。
- 字符串插值在第一个 `}` 而不是匹配的 `}` 处结束其体——花括号现在按
  深度计数，嵌套字符串/字符字面量与注释内的花括号从不计数。
- 十六进制字面量之后的数字后缀错误词法（`0xFFbyte` 以无意义诊断失败，
  `0xFFf64` 静默词法为普通十六进制整数）——完整单词的后缀现在终结
  十六进制数字串。
- 深嵌套源溢出解析器的 JavaScript 栈，以裸 `RangeError` 死亡而不是诊断
  ——解析器现在强制嵌套深度上限，把深构造报告为普通编译错误。
- 语言服务器在病态的 `textDocument/didOpen` 或 `didChange` 上退出——
  来自通报的错误现在报告给客户端且服务器继续服务。
- trait 的裸名字写在需要类型的地方被报告为 `unknown type`——消息现在
  说明该名字是 trait 并点名两种拼法（`dyn Payable`，或界限
  `[T: Payable]`）。
- 补全在光标的任何位置都提供 trait 的裸名字——服务器现在读取位置
  （类型位置只提供类型，`dyn` 之后、界限中与 `impl` 之后提供 trait 名，
  转换只提供其数值目标）。
- playground 编辑器不缩进——现在由括号跟随规则回答 Enter、行首输入的
  闭合括号与重新缩进命令。
- `Array[f32]` 与 f32 映射值完全无法实例化（降级器把 f32 类型的值直接传
  进参数为 i32 的字槽运行时助手）——降级器现在在每个集合调用边界重解释
  位。Map 键与 Set 元素按可哈希法则保持非浮点。
- 运行时 UTF-8 解码器拒绝了第二个字节为 `A0`..`BF` 的 `EE`/`EF` 首字节
  （代理排除法则只适用于 `ED` 首）——U+FEFF 与全部 U+F000..U+FFFF 曾被
  解码为替换字符。
- 首参数不是 `self` 的 trait 或 impl 方法可以编译，而对它的第一次调用
  使检查器崩溃——这类方法现在以指名道姓的诊断拒绝。由种子化 fuzz
  （`tools/fuzz.mjs`）发现——本版本也加入了它。
- 打印或插值任何高于 U+007F 的 `char` 发射非法 UTF-8（编码助手构建续
  字节时未掩码低六位）。
- 遮蔽声明的初始化表达式读的是新绑定而不是它遮蔽的那个
  （`let x = 1; let x = x + 1;` 绑定 1）——降级现在在初始化表达式求值
  之后再声明。
- 前导 UTF-8 BOM 使文件无法编译，`rho fmt` 拒绝格式化它——分词器现在
  跳过一个前导 BOM（其他任何位置的 BOM 仍是错误）。
- 词法与解析诊断把原始控制字符回显进消息——文本现在以 `\u{XXXX}` 转义。
- `0b12` 与 `0b2` 产出误导性的语法错误——它们现在正确报告数字串。
- 丢弃深嵌套值使编译出的程序崩溃（`rho_drop` 以每个堆子代一次递归调用
  处置垂死对象的载荷，约 7,600 层之上崩溃）——处置遍历现在是迭代的，
  释放深度受线性内存约束。
- 多分支 `match`（典型机器上约 1000-2000）以 `RangeError` 使编译器的
  降级 pass 崩溃——降级现在自底向上组装分发链，降级、RC 插入、验证与
  Wasm 发射对分支数保持线性；那条链背后的 IR 遍历器也是深度安全的。
- 一条 match 分支的模式绑定可能在外层变量的位置上遮蔽它——分支作用域
  现在随其分支关闭。
- 编译模块携带每个固定的运行时助手，无论程序是否使用它们（hello-world
  曾是 7.4 KB）——发射器现在只在降级程序可达时纳入助手（hello-world
  约 2.2 KB）。
- 字符串插值把每个标量片段经其字符串格式化器与新鲜的堆临时格式化后才
  拼接——整数、`byte` 与 `char` 片段如今乘原始值直接写进结果缓冲
  （插值密集的循环快 22-43%）。
- 非末尾块形 `match` 分支中的尾调用未被消除——分支跳过后缀如今在可证明
  的标志写入纪律下被识别为透明跳过，穿过 match 分支的 1,000,000 层递归
  以常数栈运行。
- 经插值或任何 i64 转文本路径格式化 `i64` 的最小值打印出结尾的 `(` 而不是
  最后的 `8`（操作码常量错标）——极端值由测试钉住。
- 整数、`byte` 或 `char` 的 `print`、`println`、`eprint` 与 `eprintln`
  经堆字符串格式化，每次调用两次写——专用运行时助手如今每次调用发出一条
  `fd_write`。
- 任何可达代码都不调用的用户函数被发射进每个模块——可达性现在在发射时
  对合并后的程序运行（带 400 个死助手的模块编译出与没有它们时相同的
  字节）。
- `?` 运算符拒绝任何聚合载荷的编译（成功臂把解包的载荷安置到脱糖的内层
  分支帧，而其消费者住在函数的帧里）——脱糖现在在外围帧预声明目的地。
- 数字串只有分隔符的数字字面量（`0x_`、`0b_`、`1e_`）被静默接受为数字
  ——它们现在报代码一直想要的错误。
- 字符字面量现在像字符串字面量一样精确验证转义序列（`'\q'` 与 `'\xZZ'`
  是编译错误，而不是静默求值）。
- 结构体字段或枚举载荷类型提到 `Option[..]` 时，非限定 `None` 曾停止
  解析——现在只有自带 `None` 变体的用户枚举才遮蔽裸名。
- 弱环被干净收集——持有指向自身的 `weak[T]` 的结构体在 drop 时把它的块
  退休两次（`__rho_live_objects()` 落到 -1）；`rho_drop` 现在在处置前
  快照 `weak_rc`。
- 堆对象的强计数现在跟踪源程序的最后一次使用——字段读取与赋值曾经
  编译器拥有的、活到作用域结束的容器副本运行，程序的最后一个强引用被
  改派走之后 `weak_upgrade` 仍能找到对象。
- VS Code 扩展客户端安全地拆掉它的语言服务器——`stop()` 现在先认领子
  进程，dispose 与 `deactivate` 竞速无法再向替换服务器发送第二条
  `shutdown`/`exit`。

### 已知限制

见 [README 的 Status](README.md#status)。简言之：守卫、范围模式与浮点
字面量永远不满足穷尽性。
