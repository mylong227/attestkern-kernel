# ADR-006: 事件/审计/策略端口边界与同步语义

- 状态：Accepted（2026-12-19）
- 决策者：架构负责人（审计/安全 owner 复审）
- 关联：ARCHITECTURE_OPTIMIZATION_PLAN_2026-12.md §14.2 任务10、§8.1、§9.2 可选 ADR-006、§9.5；AGENTS.md §5
- 取代：无

## Context

阶段 3–4 要把 audit-receipts、policy-safety 等从 core 的直接 import 改为端口注入。这里的安全风险最高：现有系统依赖 append-only 事件日志、单 issuer/连续 seq/前哈希链/JCS/签名/锚定字节一致、tool_call/tool_result 配对、压缩确定性、以及审批/沙箱/能力的同步 fail-closed 裁决。若把这些观察者改成异步 fire-and-forget 或可选失败，会在“解耦”名义下引入 fail-open 与顺序漂移。

## Decision

1. **同步优先**：安全/审计关键观察者经端口接入时，**必须保持同步、顺序与 fail-closed**，不能改成 fire-and-forget 可选失败。同步 hook 保持原调用顺序；端口契约负例/篡改/超时测试覆盖。
2. **不可改变的不变量**：事件 append-only/seq 可回放；每个 tool_call 必配 tool_result（异常补失败结果）；压缩同输入同字节/可重建；回执链单 issuer/连续 seq/前哈希链/JCS/签名/锚定字节一致。任何“为了解耦”引入的异步边界、进程边界或缓存重试策略都必须先证明不改变这些契约。
3. **端口归消费方**：`runtime-core` 定义或复用的小端口（如 `AuditSink`/`ReceiptObserver`/`HostFacade`/`AgentPort`，名称以实现为准）归 core 公开面所有；能力模块单向依赖并实现它。必需端口（尤其审计/策略/安全 sink）缺失、重复或错误 token 必须启动失败，并有负例测试；required/optional 明确，不用 optional 掩盖必需依赖。
4. **绞杀式迁移约束**：纯读取/校验/投影可在同一已捕获输入上做只读 shadow 对比（双算不双写）；签发、append、事件、计量、工具/OS/网络等有副作用路径在同一时刻只允许一个 authoritative writer，原子切换后停旧，失败 fail-closed，绝不自动让第二个 writer 接管。
5. **审计/策略顺序**：迁移先 audit-receipts（不变量清晰、强测试、风险低于 policy），再 policy-safety（最谨慎：同步、fail-closed、不能通过端口调用链偷偷 fail-open）。由安全/回执 owner 在第一个模块迁移前完成同步边界评审，结论落到 ADR/测试而非口头惯例。

## Consequences

- 正面：core 不再 import 审计/安全实现，同时安全语义有明确书面约束和负例测试守护。
- 代价：同步端口牺牲部分“可异步扩展”的灵活性，这是刻意取舍——本系统复杂度在安全/回执/并发顺序，宁可同步也不冒 fail-open 风险。
- 门禁：端口契约测试（错误/取消/超时/失败闭）、回执/事件顺序测试、篡改/缺证书负例纳入阶段 2–4 的 characterization 与验收；任何降级为可选失败的改动一律拒绝。
