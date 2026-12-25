# ADR-002: 配置单一来源

- 状态：Accepted（2026-12-19）
- 决策者：架构负责人
- 关联：ARCHITECTURE_OPTIMIZATION_PLAN_2026-12.md §4、§9.3、§11.1；AGENTS.md §4
- 取代：`docs/CONVERGENCE.md` 中“zod 单源”的**声明**（当前代码未实现，本 ADR 给出可落地的单源定义与迁移路径）

## Context

`docs/CONVERGENCE.md` 声称“一份配置 schema：zod 单源生成类型、默认值、校验、文档”，但 `src/kernel/config/**` 中没有任何 zod 引用。实际存在多份手写源：`AttestConfig`（462 行可选大接口）、`FileConfig`、`Known_KEYS`、`NUMBER_FIELDS`、`ENUM_VALUES`、各段 Validator、`ConfigValidation`（699 行/22 static）、`ConfigFieldGuard`、默认值散落在 `defaults/*.json`、适配器常量、`ConfigBuilder` 私有常量、调用点 `??`（966 处粗筛）。

`RuntimeFlags` 是第二配置平面：它从 `KernelEnv.current()` 读 `ATTESTKERN_*`，默认值写在 getter，注释明确“不进用户配置 schema”，被 `Agent`/`StepToolExecutor` 在运行时直接 `fromProcess()`。同一持久化配置在不同进程环境表现不同，运行输入无法由配置唯一解释。

`ConfigFactory.build`（150 行）用条件 spread 拼装，注释记录了九次以上“声明未接线”事故——字段放错对象时 TypeScript 不报错，功能或安全静默失效。

## Decision

1. **目标模型**：外部输入（程序参数 / `attestkern.json` / 环境变量与秘密）→ 启动层 `ConfigComposer` 按模块 `ConfigSlice` 一次性组合解析 → 冻结的 `ConfigSnapshot`（按模块分组的 typed slice）→ Runtime/Session/Turn/Adapter 构造注入。运行时只接收已解析的只读窄类型，不再读 env、不再手工透传。
2. **唯一事实源**：每项 B 类配置（超时/重试/TTL/批大小/并发/预算/开关）只有一个模块所有者、一个 schema、一个默认值、一个校验点、一个文档来源、一个真实消费者。类型由 schema 推导，不手写多份同字段接口。默认值只在 schema/owner 定义一次。
3. **schema 引擎**：新 slice 与迁入字段统一用仓库已依赖的 **zod**（不引入第三套引擎）；schema 与启动配置层放在启动配置模块，**不放进 foundation**（foundation 只依赖自身纯原语）。内部 wire shape 继续用 Shape。同一字段任何时刻只有一个校验 owner：未迁字段沿用现有 Shape/configValidation owner，不得并行再写 zod 双校验。
4. **优先级**：显式程序参数 > 配置文件 > env 覆盖 > 模块默认值。秘密只来自 env/密钥管理，不从配置文件读取。与现行 limits 的“配置>env>默认”一致并扩展到全部 B 类值。
5. **fail-closed**：未知键、类型/枚举错误、范围越界、跨字段冲突启动即失败；安全项/安全档位非法绝不静默回落。只对显式标注的非安全项提供带 provenance 记录的回退。
6. **第二平面的处置**：`KernelEnv` 保留为 OS 环境唯一直读边界（`config.envSites=1` 保持），但调用者只限 `ConfigComposer`/启动层及确实构造子进程环境的适配器。`RuntimeFlags` 改为启动层 env→输入映射器或删除；`Agent`/`StepToolExecutor` 删除 `fromProcess()`；其默认值（skillBudgetChars 12_000、loopMaxMs 8h、loopSoftMs 30min 等）与 0/未配置/非法值语义迁入对应 slice 并逐一保留为测试。
7. **过渡**：一次启动只解析一次形成唯一 `ConfigSnapshot`。已迁字段由 slice 解析；未迁字段由旧解析器/旧 codec 在启动层解析一次，生成**无默认、无校验、无 env 读取**的只读 legacy projection 供旧模块使用；旧模块不得在运行时再读 env/再解析，也不得保留第二套默认。`ResolvedConfig extends AttestConfig` 的“可选贯穿”改为由 slice 组成的已解析类型。启动层记录脱敏后的有效配置/来源摘要供回放审计。
8. **回滚**：回退提交或部署版本；不做同一进程内的运行时双路径。若确需运行时热更新，必须是显式事件/策略快照替换，不改变后台 env 读取；安全字段不得运行时双解析。
9. **手写清单退役**：`KNOWN_KEYS` 由组合 schema 的 strict object 代替；`NUMBER_FIELDS`/枚举表从 schema 生成或删除；`ConfigKeyAliases` 仅作启动层一次性 legacy codec（带弃用告警与删除版本/日期）。配置键必须有真实消费者，“每个配置键有 consumer”纳入机检（动态消费可人工白名单+理由登记）。

> **2026-12-25 更新**：`ConfigKeyAliases` 已按用户指令直接移除；配置解析、bundle 补丁与工作区信任过滤只接受规范键，旧别名按未知键 fail-closed。

## Consequences

- 正面：一项字段从 8 处同步改为 1 处；漏接线在类型/启动期暴露而非运行期静默；运行输入可解释、可回放。
- 代价：需先建 slice/composer 骨架并迁移一条垂直链（limits + modelRetry/Circuit + RuntimeFlags 旋钮），迁移期保留 legacy projection 与旧消费者。
- 门禁现状：`config.envSites=1`、`config.bareReads=0` 等风险指标已有；`config.fields` 体量指标及“无主字段=0”的改造见 ADR-005。本阶段不新增字段而无 owner/consumer。
- 文档：`docs/CONVERGENCE.md`、`docs/ARCHITECTURE.md` 中手写重复字段数与“zod 单源”声明须在阶段 5 改为从真实 schema 生成或链接生成物，消除 128 vs 132 等漂移。
