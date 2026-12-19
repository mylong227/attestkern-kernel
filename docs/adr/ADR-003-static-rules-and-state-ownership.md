# ADR-003: 静态规则与状态生命周期归属

- 状态：Accepted（2026-12-19）
- 决策者：架构负责人
- 关联：ARCHITECTURE_OPTIMIZATION_PLAN_2026-12.md §5、§9.4、§11.2；AGENTS.md §1/§2；提交 `7a1600de`（项目标准修订）
- 取代：取代“禁 function 关键字、一文件一类、第二份即抽”的机械表述（已于 `7a1600de` 写入 AGENTS.md 与 coding-style skill）

## Context

仓库有 968 个 TS 类，其中 398 个纯静态类（42.7%），静态方法约占 47.2%。部分纯静态类是合法的纯计算（`Jcs`/`Canonical`/`Crc32`/shape 守卫），但相当一部分是把应用服务伪装成命名空间：`ConfigValidation`（699 行、读 `node:fs`）、`AuditPacks`/`AuditBundles`/`Rfc3161Verifier`（验证工作流）、`ProjectInstructions`（`public static defaultReader`）、`ModelRequestHash`（`private static slots`）、`RepoMapEngineProvider`（`static shared` + `reset()`）、`RetryingModel.realDelay`（静态可写测试钩子）。

根因之一是“禁 function 关键字 + 一文件一类”的编码规则制造静态壳：把模块级纯函数机械改名为 `Class.staticMethod`，满足了风格机检却未带来职责、封装或可替换性，反而让 I/O 流程看起来像无状态工具类。静态调用表面简洁，实际依赖隐藏在 import 与文件系统里，测试只能靠全局 setter/reset 隔离，同进程多 Runtime 相互污染。

## Decision

1. **判据不是 static 关键字数量，而是依赖是否显式、状态归属是否明确、是否可替换**。
2. **允许静态**：纯计算/纯值静态类（canonical、哈希、编码、schema、纯数学/文本）；无状态纯校验/解析的组合子；纯装配工厂仅限组合根/模块安装器且全部输入显式；密码学纯算法。
3. **必须实例 + 构造注入**：有 I/O（fs/net/子进程/文件/网络）、时钟、随机、环境、缓存、注册表、生命周期或跨步骤编排的静态“工具类”。验证/读取/编排是服务，不是纯函数。
4. **禁止**：静态可写缓存、静态注册表、静态 setter/测试钩子（如 `static defaultReader`/`static realDelay`）、靠 `reset()` 的测试隔离。
5. **例外**：经实测有价值的进程级共享基础设施须由组合根创建、注入、明确 owner/失效/引用计数/close、可测试隔离；不是隐藏 `static shared`。`RepoMapEngineProvider` 的索引缓存（约 8.6s 收益）属此类，保留缓存但显式化为 pool，不直接判死。
6. **状态归属层级**：进程/组合根（只读数据、明确共享资源池）→ Runtime（配置快照/实例服务/缓存）→ Session（跨回合状态）→ Turn（预算/完成判定）→ Step（本步投影/usage）。禁止跨层泄漏；模块不得共享可变单例。
7. **迁移 recipe**（逐类，不全仓重写）：列隐式依赖/副作用 → 分纯核心 → 定义注入端口的用例服务（如 `AuditPackVerifier` 接收 `ArtifactReader`/`Clock`/`TrustRootResolver`）→ 以 characterization 测试保持行为 → 定 owner/生命周期与 close → 删除旧静态入口/静态字段 → fake 端口与多 Runtime 隔离测试。**不追求“所有静态为零”。**
8. **前三个候选**（按性价比）：`ConfigValidation`（与阶段 1 slice 同步）、`ProjectInstructions`（Loader + 注入 reader/limit/cache，保留文件安全/大小上限/符号链接遏制）、`ModelRequestHash`（默认归 Session 实例，输出逐字节不变）。随后 `RepoMapEngineProvider`、审计验证工作流、`RetryingModel.realDelay`、`LiveSessionRewindRegistry`。
9. **编码规则同步**：AGENTS.md 与 coding-style skill 已允许模块内纯私有箭头 helper、值对象合并、按内聚而非一类一文件；本 ADR 补记迁移影响与例外，不另立一套规则（`7a1600de` 已发布，本 ADR 只记录决策与后续待办）。

## Consequences

- 正面：依赖在构造签名可见、测试可 fake 替换、并行 Runtime 隔离、类不再因“命名空间”而膨胀到 600–700 行。
- 代价：迁移需 characterization 测试护航，安全/回执/压缩域不得借“行为不变”跳过原有判据；缓存迁实例需保留实测收益（显式 pool），不能因“去掉缓存”造成启动回退。
- 门禁现状：纯静态类数量、静态比例**不作为成功指标**；改为“不纯静态服务清单”（静态类直接 import I/O/env/time/随机/具体 adapter 或持有非只读 static 字段即红，除非在组合根/平台 adapter 允许清单并过期复审）。阶段 0 先出清单，阶段 5 机检（见 ADR-005）。
- 验收：阶段结束时 60 个直接 Node I/O 静态类中非启动/非平台适配类清零；20 个静态可变字段除经批准共享基础设施外全部迁实例；**纯静态类不设清零目标**。
