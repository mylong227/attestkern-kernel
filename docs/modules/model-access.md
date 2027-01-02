# 模型接入（model-access）

## 责任

将宿主请求交给选定的模型适配器，汇总尝试次数与用量。

## 不变量

重复适配器标识在装配时拒绝。失败注册不能改变默认表。取消停止后续尝试，已发生的用量仍要计入。
能力证据不跨模型版本继承：编解码器能承载某字段只记在编解码器层，某个模型版本没登记就是 `unknown`；带「通过」状态的格必须有用例与日期，声明不得冒充验证。读取能力只投影证据，不触发探测。
终止标记之后的流式分片一律忽略，不得投递增量或收成可执行调用；结束原因确定后只接受用量。

## 入口

从 `@attestkern/kernel` 注入 `ModelPort`。模型注册表实现见 `src/kernel/adapters/model/modelAdapterRegistry.ts`，旧的 `/adapters` 公开入口已退役；仓内扩展和诊断测试直接导入实现。

[单元演练](../../tests/unit/modelAdapterRegistryInjection.test.ts)在独立注册表注册 `sdk-probe`，取出工厂创建模型；[包外测试](../../tests/contract/sdkPackage.test.ts)验证宿主经顶层 SDK 运行。无需修改核心和中央配置。注册表固定每条规格并拒绝重复标识。文件配置里的内置标识仍由 `MODEL_ADAPTER_IDS` 约束，新增内置协议需同步 [适配器清单](../../src/kernel/adapters/model/modelAccessContribution.ts)及端点数据。

- [ConfigBuilder.buildRouterAdapter](../../src/kernel/config/configBuilder.ts) 按路由条目、`providerPresets`、`endpointDefaults` 的顺序选择端点。预设与缺省端点分别读取 `defaults/providers.json` 和 `defaults/endpoints.json`。
- [RouterEntryPricing](../../src/kernel/adapters/model/routerEntryPricing.ts)归一化每千或每百万 token 的价格。路由与预算都调用它，随包价格表也复用其有限数和非负检查。`RoutePricing` 选费率，`BudgetedModel` 和 `CostBudget` 管理预留与结算。
- [ModelTransportStack](../../src/kernel/adapters/model/modelTransportStack.ts)在单次计费层外依次包装重试和熔断。每次调用独立预占额度，失败时已知用量立即入账，成功时缺失的用量先估算再合并。预算拒绝不计入下游故障。取消走 `CancelledModelCallError`。缺省适配器标识沿用模型注册表的 `MOCK_ADAPTER_ID`。
- [CostBudget](../../src/kernel/adapters/model/costBudget.ts)同时维护三种可解释读数（EX-02）：`priceVersion`（价目表内容版本，待核对凭据与费用轨迹都携带它，对账时可发现价目漂移与计费单位冲突）、`usageByModel`（按模型汇总 token 与费用，`verifiedCostUsd` 只收端点回传用量且命中价目表或经账单核对的费用，估算与兜底单价记入 `estimatedCostUsd`，核对后估算就地转入已核）与 `attempts`（有界费用轨迹：`completed` 单次成功、`dispatched-incomplete` 已付费失败、`pending-reconcile` 响应已收齐但费用待核对、`not-dispatched` 校验未派发即拒绝，只保存脱敏标识）。`TaskResult` 在配置费用预算时把同一份读数投影进 `usage`。路由决策日志 `model.route.decision` 附带 `routeReason`。
- `ModelRequestGuard`、`RequestStallGuard` 管请求与停滞。调用方取消与空闲超时以先发生者为准，取消后到达的计时回调不能触发重试。`ModelHttpErrors` 归类 HTTP 错误，`SseParser`、`SseFrames` 解析事件流。聊天补全、Responses、Anthropic、Gemini 和 llama.cpp 各自保留请求格式、工具增量、结束标识与用量解码。

## 能力矩阵

[ModelCodecCapabilities](../../src/kernel/adapters/model/capability/modelCodecCapabilities.ts)是编解码器层基线：每个内置适配器按十三个轴（文字、流式、工具、多工具、两档结构化输出、图像、文件、缓存读写、用量、取消、最大上下文）记 `controlled-pass`（带用例与日期）或 `unsupported`（带原因）。[ModelCapabilityMatrix](../../src/kernel/adapters/model/capability/modelCapabilityMatrix.ts)把基线与模型版本级记录解析成行，联合标识是适配器（协议）+ 端点类型 + 提供商 + 模型版本；记录经构造参数登记，`with` 返回新实例。随包记录目前只有演示适配器；真实模型的 `real-verified` 证据由评测侧在真实验证后登记，不预填。

[ModelAdapterRegistry.create](../../src/kernel/adapters/model/modelAdapterRegistry.ts)是构造内置适配器的唯一入口：路由条目与 SDK 快捷串都经它构造，返回的端口带 [ModelCapabilityGate](../../src/kernel/adapters/model/capability/modelCapabilityGate.ts)。门禁按请求推导必需轴（[ModelRequirementAxes](../../src/kernel/adapters/model/capability/modelRequirementAxes.ts)，与路由候选过滤共用），已知 `unsupported` 即以 `ModelPreflightError`（`NOT_SUPPORTED`、`attempts = 0`）拒绝，预算层因此不挂账、熔断器不计失败。路由条目的 `capabilities` / `maxContextTokens` 只填补 `unknown` 为 `declared`。

[ModelCapabilityExplainer](../../src/kernel/adapters/model/capability/modelCapabilityExplainer.ts)生成缺口说明：模型、端点、提供商、缺哪项、可选修复方式。路由候选全部被跳过时的 `NOT_SUPPORTED` 文案与任务入口的入场检查都用它。

## 配置

`model` 接收端口或已配置的模型标识。`config.modelRetryMaxAttempts` 和 `config.modelRetryBaseDelayMs` 控制重试。凭据留在启动层。

[模型路由切片](../../src/kernel/config/slices/modelRoutingSlice.ts)接收 `reasoning`、`modelRouter` 和 `routePricing`。前两项沿用文件的 `model` 分组。完整路由必须有受支持的策略和至少一个候选模型。宿主价目表按每百万 token 计价，优先于条目价格。条目也兼容每千 token 价格，同一条目不得混用两套单位。

预算以模型名查价。同名条目可以使用不同厂商，但换算后的输入、输出、缓存读写单价必须一致，也可以全部省略。若定价不同，请给模型使用不同名称。`roles` 中写明的目标必须出现在 `entries` 中，未配置映射的角色在 `by-role` 下仍使用首个候选。

## 测试

检查模型创建、错误返回和重名冲突后的重新注册。[跨 codec 语义一致性](../../tests/unit/modelSemanticParity.test.ts)用同一业务用例 × 五种协议的合法响应片段比较归一结果（文本、用量、缓存、终止原因、工具调用），并覆盖重复终止帧、流中断、取消、截断的工具调用与请求侧投影，是编解码器基线 `controlled-pass` 的证据来源；改基线必须同步改它。[能力矩阵与门禁](../../tests/unit/modelCapabilityMatrix.test.ts)覆盖证据校验、不跨模型继承、门禁拒绝形态与改路由的能力要求。

```sh
npm test -- tests/unit/modelCapabilityMatrix.test.ts tests/unit/modelSemanticParity.test.ts tests/unit/modelAdapterRegistryInjection.test.ts tests/unit/modelAdapterContract.test.ts tests/contract/sdkPackage.test.ts tests/unit/modelStreamIntegrity.test.ts tests/unit/retryUsageMerge.test.ts tests/unit/routePricingDefaults.test.ts tests/unit/sseParser.test.ts
```
