# AttestKernel 对标调研与产品需求

**第一目标是让接入者只认识 AttestKernel。** 一个包、一个导入名称、一个内核实例。普通用户只学创建、执行、关闭。打开审批、持久化、工作台或审计时继续使用原实例，模型适配器、运行时、存储、权限和证据组件都由内核组装。

需求基准为 2026-12-31 的 develop 提交 `a23676dc`。源码已加入 SDK-01 兼容入口、SDK-02 任务配置和 SDK-03 任务结果，运行验证进度见各节。外部对照来自各项目官方资料。本地观测、历史结果与待验证目标分别标注。本文不使用主观分数作为验收依据。

**建议先读 [单入口需求](01-single-entry.md)，再按 [首批开发任务与验收](07-acceptance.md) 排期。** 所有旧接口对应的迁移去向见 [导出清单](08-exports.md)，当前执行进度以 [09 执行清单](09-backlog.md) 为准。

**开发阅读顺序**　35 项需求的每节都先列代码归属和实施顺序，再列场景与验收。SDK-01 至 SDK-03 提供六项任务操作、统一结果和已提交事件重连。无参和旧配置对象保留原有行为。SDK-06 才处理破坏性变更。标为拟议、新增设计或目标的其余能力仍待开发。

## 1　接入者应该看到什么

本轮源码支持字符串直接创建。真实模型须先由宿主配置厂商凭据。下例展示日常路径，不会自动批准工具执行。改成 `AttestKernel.create('mock')` 可走无凭据模拟流程。尚未升级到此版本的宿主继续用 `AttestKernel.create({ model: 'deepseek' })` 或无参模拟。

```js
import { AttestKernel } from '@attestkern/kernel';

const kernel = await AttestKernel.create('deepseek');
try {
  const result = await kernel.runTask('不用工具，简要介绍你的能力。');
  process.stdout.write(result.finalText ?? '');
} finally {
  await kernel.close();
}
```

**核心改进**　把这种简单程度扩展到真实工程。当前根入口公开 60 个符号，12 个子路径另有 541 个导出条目。创建输入允许手工传入端口和通用配置，实例也暴露多种内部对象。接入者难以分辨哪些必需、哪些可选、哪些有风险。

| 场景 | 目标体验 | 内核内部完成 | 验收 |
|---|---|---|---|
| 首次安装 | 一个导入，模拟零输入，真实预设一个字段 | 默认选择、模型解析、依赖检查、生命周期 | A01～A03 |
| IDE、Web 和持续对话 | 提交任务、显示进度、按会话取消和继续 | 事件顺序、存档、锁、断线处理 | A04～A06 |
| 工程代码变更 | 用户只做必要授权，看一份交付结果 | 工具选择、检查计划、审查、费用与失败分类 | A07～A11 |
| 长期项目 | 选用持久化和记忆，随时更正要求 | 上下文预算、检索、撤回、作用域和版本校验 | A12～A14 |
| 安全与审计 | 用户批准具体动作，接收方独立验收 | 策略、后端隔离、回执、证书、最小披露 | A15～A16 |
| 运行恢复 | 看到能恢复什么、哪项需要人工确认 | 历史校验、预览、对账、接管和冲突保护 | A17～A19 |
| 插件和发布运维 | 显式启用、查看状态、按版本升级 | 声明检查、资源回收、遥测、兼容和来源验证 | A20～A22 |

**授权边界**　简化接线不能变成替用户批准动作。业务身份、组织权限、厂商凭据、外部事务事实和独立信任材料由可信宿主提供。普通业务不需要为未启用的能力提供空实现。内核不能替外部业务系统编造这些事实。

## 2　与主流方案逐项比较

| 能力 | 主流参照 | 本项目现状及差距性质 | 追平要求 | 可争取的超越 |
|---|---|---|---|---|
| 对接门槛 | [Codex SDK](https://developers.openai.com/codex/sdk/) 和 [OpenAI 快速开始](https://openai.github.io/openai-agents-js/guides/quickstart/) | 基准 README 原样报错。本轮改为可运行示例和六项任务操作，旧入口仍公开多类装配能力 | SDK-01～06 只保留一个具名导出，十类示例均只用它 | 新用户配对实验，首个成功任务耗时中位数至少再降 25% |
| 真实编码能力 | [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview)、[SWE-bench](https://www.swebench.com/SWE-bench/guides/evaluation/) | 单模型历史 35/40，当前没有同题对手成绩，差距幅度未知 | EV-01～04 使用独立仓库验收和同条件对照 | 在质量、成本两条预先约定的路线中证明一条 |
| 架构与配置 | [本仓模块边界](../../ARCHITECTURE.md)及真实扩展成本 | 静态依赖治理已有成效，缺少跨版本消费者成本证明 | IN-04 简化公开面同时保持核心隔离 | 新业务扩展不改内核源码，兼容成本可实测 |
| 模型接入与成本 | [OpenAI 模型接口](https://openai.github.io/openai-agents-js/guides/models/)、[Claude 成本记录](https://code.claude.com/docs/en/agent-sdk/cost-tracking) | 协议适配、路由与计费已有，实际型号差异和跨模型质量待测 | EX-01、02 分版本验证语义、费用和取消 | 同一调用切换模型，保留可核费用和故障解释 |
| 工具、审查和协作 | [Claude 内置工具](https://code.claude.com/docs/en/agent-sdk/overview)、[OpenAI 协作](https://openai.github.io/openai-agents-js/guides/agents/) | 有任务执行、验证、交接。新增执行机制的收益证据不足 | EX-03～05 完整修改、独立复验、可靠交接 | 减少错误交付、冲突和重复工作，收益覆盖额外开销 |
| 上下文和记忆 | [LangGraph 记忆](https://docs.langchain.com/oss/javascript/langgraph/add-memory) | 压缩评测引用旧路径。十题记忆命中只验证检索 | CT-01～05 准确评估保留、召回、检索与前缀成本 | 给出每条关键决定的来源、替代、失效与最终使用情况 |
| 安全和授权 | [Claude 权限](https://code.claude.com/docs/en/agent-sdk/permissions)、[OpenAI 工具护栏](https://openai.github.io/openai-agents-js/guides/guardrails/) | 离线恶意文本命中 5/24，最终动作风险率未知 | SA-01～03 分层验证且保护正常任务 | 跨入口提供相同、可解释、可复核的权限结论 |
| 审计与追踪 | [OpenAI 追踪](https://openai.github.io/openai-agents-js/guides/tracing/) | 追踪、签名回执与离线复核已有，多实例保证范围表述不一致 | SA-04、05、IN-03 统一状态和故障路径 | 接收方在独立环境核对授权、版本、实际动作与交付结果 |
| 会话、恢复与回退 | [LangGraph 容错](https://docs.langchain.com/oss/javascript/langgraph/fault-tolerance)、[Claude 文件回退](https://code.claude.com/docs/en/agent-sdk/file-checkpointing) | 检查点、租约与效果对账已有，复杂操作仍需手动接线 | PS-02、03 区分回放、恢复和重试 | 撤销前准确列出可恢复项、冲突与不可逆外部动作 |
| 性能与多主机 | [LangGraph 检查点后端](https://docs.langchain.com/oss/javascript/langgraph/checkpointers) | 已实测 SQLite 追加随历史增长。共享后端与跨机验证存在差距。没有竞品速度数据 | PS-01、04、05 先补基线和本地效率，有需求再接共享存储 | 对照相同负载，在保证完整性前提下验证更低延迟和可靠接管 |
| 协议与生态 | [MCP](https://modelcontextprotocol.io/specification/latest/basic/lifecycle)、[ACP](https://agentclientprotocol.com/protocol/initialization)、[Claude 插件](https://code.claude.com/docs/en/agent-sdk/plugins) | 协议覆盖广，部分只有仓内互通，外部编辑器及插件升级证据需细分 | IN-01、02 对每个声明提供真实版本和互通结果 | 不增加客户端接口即可切换宿主、恢复和复核 |
| 生产发布 | [npm 来源证明](https://docs.npmjs.com/generating-provenance-statements/)、[本仓发布契约](../../RELEASE.md) | 开发版、候选和实际安装包能力不同，尚未进行此次三平台复验 | IN-05 同一包通过升级、安装与回退 | 消费者能从版本追到源码、平台产物及对应验收材料 |

行业参照用于定位能力和设计差异。表中“超越”均为验证目标。没有证据支持对全部框架做统一排名。产品界面和内核 API 的使用条件不同，测试时必须分组。

## 3　交付目录和优先级

| 文件 | 内容 | 主责 |
|---|---|---|
| [01 单入口需求](01-single-entry.md) | 6 项，最高优先。输入、结果、日常 API、高级操作、42 个公开名称和 16 个参数迁移 | SDK 与组合层 |
| [02 真实效果评测](02-evaluation.md) | 4 项，失败复现、题库、独立验收、对比口径及统计限制 | 评测与业务验收 |
| [03 执行与交付](03-execution.md) | 5 项，模型、费用、工具、测试审查、协作 | 模型与运行时 |
| [04 上下文](04-context.md) | 5 项，压缩、用户更正、记忆、代码检索、缓存 | 上下文与记忆 |
| [05 安全与审计](05-safety.md) | 5 项，文本与动作、审批、隔离、独立复核、并发回执 | 策略与审计 |
| [06 持久化](06-persistence.md) | 5 项，SQLite、恢复、回滚、共享存储、资源 | 存储和运行时 |
| [06B 接入与运维](06b-integration.md) | 5 项，协议、扩展、诊断、内部边界、发布 | 协议宿主和发布 |
| [07 实施与验收](07-acceptance.md) | 六阶段路线、首批八个开发任务、22 组验收、决策条件和实测记录 | 交付负责人 |
| [08 旧接口处置](08-exports.md) | 13 个代码入口、167 个值条目和 434 个纯类型条目，含跨路径重名 | SDK 与实际消费方 |
| [09 执行清单](09-backlog.md) | 收口任务、SDK-02 收尾与剩余需求的执行顺序、状态、完成判据和进度记录 | 交付负责人 |

P0 表示单入口交付或受控上线前需要解决的关键事项，P1 表示对应场景启用前需要补齐的能力。用户优先目标可以先独立发布迁移版本，不能用扩展功能拖延简化接入。

## 4　哪些决定已明确，哪些需要证据

- **已明确**　外部只使用 AttestKernel，其他实现内收。不得通过保留一整套对外类、挪到其他子路径、改成巨型选项对象来满足表面数量。
- **本方案建议**　保留 create、runTask、close 的现有习惯，六个日常实例方法加四组按需业务操作为上限。先提供迁移版，后发布明确标识的破坏性版本。单机优先，确有多主机需求时优先验证 PostgreSQL。
- **尚待验证**　第三方消费方依赖范围、同模型编码效果、真实成本与性能、首次接入耗时、各真实客户端版本和多主机接管。实施前先冻结测试口径。本文百分比、样本量与时限是建议目标。既有更严格的安全及发布规则继续生效。
- **明确不做**　不因减少导出而删除用户所需功能，不降低审批、审计或完整性检查，不为“领先”改分母或跳过对照组失败，不把文档方案当成已发布特性。
