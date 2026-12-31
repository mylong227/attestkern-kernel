# ADR-003: 静态规则与状态生命周期归属

- 状态：Accepted（2026-12-19）
- 决策者：架构负责人
- 关联：[AGENTS.md](../../AGENTS.md) §1、§2
- 取代：取代“禁 function 关键字、一文件一类、第二份即抽”的机械表述（已于 `7a1600de` 写入 AGENTS.md 与 coding-style skill）

## Context

只看 `static` 关键字无法区分纯计算和依赖文件、时钟或共享状态的服务。评审时检查依赖、生命周期和实例隔离。

## Decision

1. **判据不是 static 关键字数量，而是依赖是否显式、状态归属是否明确、是否可替换**。
2. **允许静态**：纯计算/纯值静态类（canonical、哈希、编码、schema、纯数学/文本）；无状态纯校验/解析的组合子；纯装配工厂仅限组合根/模块安装器且全部输入显式；密码学纯算法。
3. **必须实例 + 构造注入**：有 I/O（fs/net/子进程/文件/网络）、时钟、随机、环境、缓存、注册表、生命周期或跨步骤编排的静态“工具类”。验证/读取/编排是服务，不是纯函数。
4. **禁止**：静态可写缓存、静态注册表、静态 setter/测试钩子（如 `static defaultReader`/`static realDelay`）、靠 `reset()` 的测试隔离。
5. **例外**：经实测有价值的进程级共享基础设施须由组合根创建、注入、明确 owner/失效/引用计数/close、可测试隔离；不是隐藏 `static shared`。`RepoMapEngineProvider` 的索引缓存（约 8.6s 收益）属此类，保留缓存但显式化为 pool，不直接判死。
6. **状态归属层级**：进程/组合根（只读数据、明确共享资源池）→ Runtime（配置快照/实例服务/缓存）→ Session（跨回合状态）→ Turn（预算/完成判定）→ Step（本步投影/usage）。禁止跨层泄漏；模块不得共享可变单例。
7. **迁移 recipe**（逐类，不全仓重写）：列隐式依赖/副作用 → 分纯核心 → 定义注入端口的用例服务（如 `AuditPackVerifier` 接收 `ArtifactReader`/`Clock`/`TrustRootResolver`）→ 以 characterization 测试保持行为 → 定 owner/生命周期与 close → 删除旧静态入口/静态字段 → fake 端口与多 Runtime 隔离测试。**不追求“所有静态为零”。**

## Consequences

- 正面：依赖在构造签名可见、测试可 fake 替换、并行 Runtime 隔离、类不再因“命名空间”而膨胀到 600–700 行。
- 代价：迁移需 characterization 测试护航，安全/回执/压缩域不得借“行为不变”跳过原有判据；缓存迁实例需保留实测收益（显式 pool），不能因“去掉缓存”造成启动回退。
- `npm run impure:static:check` 检查静态 I/O 候选和可变静态字段。[例外清单](../../defaults/impure-static-allowlist.json)必须明确责任方、理由和移除条件。人工复核间接调用、时钟、随机源和只读集合的内部写入。
