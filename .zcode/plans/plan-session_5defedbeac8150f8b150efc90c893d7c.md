# 字段封装落地：默认包私有 + `pub` 字段（赶 0.3.0）

## 定案（已确认的三项选择 + 推导）

1. **默认方向**：字段默认私有，`pub` 可选标注。复用现有 `pub` 关键字——**零词法改动**（tokparity 不动）。
2. **私有作用域**：声明包目录树（同包 + 子包）。子包概念已存在（module-system.md §4），且一个谓词全覆盖：`path_in_package(调用方路径, 声明包目录)`——self `modsys/lib.rho:209/304` 与 boot `mods.c:209/314` 两侧都已实现（项级私有用同一谓词）。
3. **时机**：现在改法线，赶 0.3.0 tag。0.3.0 破坏窗口从一项（索引收紧）扩为两项。
4. **覆盖面**：std 全部 22 个 pub struct 字段全私有、无 pub 例外；跨包访问一律走方法/构造器。
5. **豁免**（包语义的馈赠）：`libs/compiler` 是单包（lib.rho facade），编译器内部全部结构体手术（Node/Ck/Gen/Asm/WModule 等）同包合法，**零改动**；测试内用户结构体同文件同包，零改动。

## 法线（docs-first 先行提交）

- `spec/syntax.md` §4.2：`field := 'pub'? ident ':' type`（枚举 payload 字段同语法位共享）。
- `spec/type-system.md` 新 §（编号顺延）：字段可见性法——非 pub 字段的**读、写、字面量点名、模式绑定**仅在声明包目录树内合法；跨包三条道全部 refusal，诊断引用字段名+结构名+声明包。
- `spec/module-system.md` §5：改写 "Fields carry no visibility at all / every field is public and frozen" 段为新法（N1.0 11b 历史注记保留、注明被取代）。
- `spec/spec.md`：0.3.0 破坏窗口条款 + §11 conformance 行；`RELEASE.md` 窗口两法；roadmap 行 id、TODO、freeze-audit。

## std 新 API（std 包内，同包字面量继续合法）

- **std/collections**：`impl[T] Default for Vec[T]`（body=现字面量）、`impl[V, K: Eq, Hash] Default for Map[V, K]`、`impl Default for ByteBuf`。泛型无 bound impl 有先例（`impl[T] Drop for Box[T]`）。
- **std/utf8**：`Step.cp()` / `Step.width()` getters。
- **std/wasm**：builder + getter 家族——`Module` 构造与 `add_type/add_import/add_func/add_table_min/set_mem_min/set_mem_max/set_mem_shared/set_import_mem_mod/add_global/add_export/add_elem/add_data/add_name` 写侧，读侧给 getter/eacher 家族供 run.rho 解码后消费（~25 个新 pub fn，本次机械式；write() 逻辑整体搬入 std/wasm 留作可选后续）。
- std/rand 已有 `new(seed: u64)`，无改动。

## 迁移清单（全部跨包 std 碰触，脚本改写 + fmt fixpoint）

- **构造 ~2,530 处**：libs/compiler 2,395（Vec 2,383 + Map 12）、tests ~98、std 跨包 34（std/wasm 30 等）。空字面量 → `Vec[X].default()` / `Map[X,Y].default()`；种子 Map（make cap-8）→ default()；非空种子（~6 处，如 `buf:["a"],n:1`）→ default()+push。
- **字段读写 ~90 处**：emit.rho 8 写 → `Vec.set`；corpus/097、battery_native(3)、battery_selfrun_tail(2) → `len()/items()[i]`；ByteBuf 读 5 → `len()/items()`；usize_counts `m.count` → `Map.len`、`Rng{state:42}` → `rand.new(42)`；utf8 Step 读 13 → getters；backends/wasm lib.rho write() ~13 + run.rho ~40 + irgen 字面量 ~15 + wasm_test ~24 → std/wasm 新 API（最大单块）。
- **测试翻转**：`tests/modsys/payload_field_test.rho`（现钉跨模块 payload 字段可读）翻成 diag 用例；新增 diag 行三条道 refusal，双 runner 字节一致（house 风格引两侧）。

## 双编译器实现（一提交，164ad5c Default 双落地为形状先例）

- **self**：`pexpr.rho` Field 节点 +is_pub；`parse/lib.rho:124-152` 字段循环吃 pub；三检查点挂可见性——字面量 `check/lib.rho:1231-1305`、访问 `field_ty :4919-4951`、模式 `pat.rho:244-304`，判定 `path_in_package(ck.cur_mod.path, TypeSym.home.pkg_dir)`；fmt round-trip。
- **boot**：parse.c 字段位、ast.h Field、check*.c 三检查点（`path_in_package` 已有）、fmt.c。
- astparity/typarity 双侧字节一致（新 flag 双侧 dump 一致即可）。

## 顺序

0. **树清障**（前置，独立提交）：ADRP far-pair 修复提交（已沙箱验证，ring82c 门）；out.txt 重生成随 0e175a1 补齐；删 typarity 残屑 `libs/compiler/zz_typarity.rho`。
1. docs-first 法线提交。
2. 双编译器实现 + diag 行提交。
3. std API 提交。
4. 树迁移提交（脚本 + fmt fixpoint）。
5. re-pin 提交：tests/out.txt、boot+self 双 canary 摘要（发射合法变化同提交 re-pin 律）、status-log 条目。
6. 全 gate（现状 ~10 分钟）→ **ring82c 起飞（9h cap）→ 0.3.0 tag 在成品栈上**。全程无飞行在空（已确认），迁移期间不起飞。

## 风险与对策

- **性能**：~2,400 个 `.default()` 调用点入编译器。对照基线：电池 550s cap、wasmtime lane 自构建 ~11.5m。若显著回退，注册 inline/fold 跟进项，不阻塞法线。
- **std/wasm builder** 是最大单块（~25 新 fn + ~92 调用点）；先机械 getter/加法器，逻辑搬迁留后续。
- canary/金标 churn 为预期内合法变化。
- 迁移不可在 ring 飞行窗口内进行——顺序已保证（0.3.0 飞行排在最后）。