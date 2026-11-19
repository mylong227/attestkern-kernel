# 2026-11 预研 S：R20 升级方案（好用收口轮：集成面 DX / 生命周期 / 配置孤儿 / 错误自愈 / 文档账实）

> 依据用户指令「让整体的项目功能好用——进一步的优化升级，整体大升级」+ R19 后双线审计
> （集成面 DX 审查 + 可配置面全面审计，22 条发现全部逐条取证复核）。R19 已把内核侧
> 「承诺了但没做」清零；本轮审计证明**易用性维度**仍有存量：P0×1 / P1×5 / P2×7 / P3×9。

## 0. 审计总账（逐条取证）

| # | 级别 | 发现 | 证据 | 处置 |
| ---- | ---- | ---- | ---- | ---- |
| 1 | P0 | docs/API.md §1.1 示例 import 不存在的 `createOmniKernel`（顶层只有类 `OmniKernel`），照抄首行即编译失败 | docs/API.md:49 | M119 |
| 2 | P1 | `close()` cancel 后立即 flush/关出口，不等在跑回合收尾——宿主 `await close(); process.exit()` 截断尾部持久化 | omniKernel.ts closeOnce | M116 |
| 3 | P1 | 可行动报错指向不存在的 `omniharness.json.example`（内核仓无此文件） | kernel-texts.json:399 | M118 |
| 4 | P1 | **interjection 全链死段**：文件面声明 + 白名单 + 严校验 + configFactory 透传四层齐全，运行时零消费（判定器恒用出厂词表；M28 复盘④预留的「核心循环接线」至今未做） | configFactory.ts:314 / interjectionLexicon.ts:109 | M117 |
| 5 | P1 | mcpServers 条目的 `env/cwd` 运行时支持（sdkMcpConnector 读取）但文件面契约无此二字段、校验器不拦条目内未知键 ⇒ 用户写了静默失效 | fileMcpServer.ts / configError.ts:57-107 | M117 |
| 6 | P1 | modelRouter 配置静默覆盖显式 `model`，无任何告警 | configBuilder.ts buildModel | M118 |
| 7 | P2 | `turnCostEnvelopeUsd` 程序面/白名单/信任闸三层齐全，文件面契约（fileConfig）缺字段 | contracts/ports/config/fileConfig.ts | M118 |
| 8 | P2 | capabilities 文档形状漂移：API.md §1.4 缺 semanticRecall/mediaStack/pluginStack/capabilityStack + securityPosture.calibratedAutonomy + handle 缺 `diagnostics()` | omniKernel.ts capabilities | M119 |
| 9 | P2 | 错误文案残留旧入口名 `createOmniKernel` ×4 | kernel-texts.json:1302-1306 | M119 |
| 10 | P2 | VALID_STRATEGIES 第二份手写（configBuilder 内联 Set ↔ contracts RouterStrategy 联合类型 7 值重复） | configBuilder.ts / routerStrategy.ts | M118 |
| 11 | P2 | workspaceTrust SAFE_KEYS 幽灵键 `contextWindow`（非 KNOWN_KEYS，文件层先拒绝，分类条目死亡） | workspaceTrust.ts:198 | M117 |
| 12 | P2 | modelRouter/evolutionRlvr 无段级深校验，entries 字段 typo 静默落默认 | configError.ts fieldValidators | 登记不修（M119 RESIDUAL §5） |
| 13 | P3 | close 后 runTask 无守卫（报错不指「内核已关闭」） | omniKernel.ts runTask | M116 |
| 14 | P3 | 一次接入静默无视 omniharness.json——诚实边界未在文档声明 | omniKernelAssembler | M119（文档明示；自动读文件违背库语义，不做） |
| 15 | P3 | KNOWN_KEYS 含纯应用层键（locale/chatMode/workspaces/pluginProfile/extends）内核零消费 | configError.ts | 登记不修（键表白名单分层为跨仓动作） |
| 16 | P3 | defaults 键词表漂移：calibratedAutonomy.json 用 READ_ONLY 大写、用户面 readOnly | calibratedAutonomyConfigValidator.ts:41-48 | 登记不修（手工桥接有判据背书） |
| 17 | P3 | 策略常量留 .ts（DEFAULT_RETRY_POLICY/GOAL_MAX_ITERATIONS 等 6 处）——各仅一份、无漂移 | retryingModel.ts 等 | 登记不修（无第二份信号，外置属口味） |
| 18 | P3 | 悬空 JSDoc（omniKernel.ts close 文档被 diagnostics 隔断） | omniKernel.ts:559 | M119 |
| 19 | P3 | 手动接线文档未提 `runtime.dispose()` | API.md §1.5 | M119 |
| 20 | P3 | examples/embed.mjs 用 `.replace('/health','')` 反推 baseUrl | examples/embed.mjs | M119 |
| 21 | P3 | 段校验器加载/校验口径不对称（context-policy cacheGuard 出厂宽/用户严） | contextPolicyConfigValidator.ts:50 | 登记不修（无害不对称） |
| 22 | P3 | capabilities().workbench.url 反推 baseUrl 模式 | API.md §1.5 | M119 |

> 外部阻塞三项复测（2026-11-19，R20 起点）：`DEEPSEEK_API_KEY` / `OPENAI_API_KEY` /
> `ANTHROPIC_API_KEY` 全 UNSET；`npm whoami` 401——R1/R3/R4 维持用户侧凭据阻塞，
> 内核侧一键命令全就绪（RESIDUAL §1 证据行随本轮刷新）。

## 1. 升级路线裁决

**路线选择**：R14–R19 六轮全部押在安全/provenance 纵深上（已饱和——十三档三形态实测
收官、内核侧零缺口）；北极星 D90 的瓶颈是「外部采用」，外部采用的瓶颈是**接入摩擦**。
因此 R20 押「好用」：把嵌入者从 `OmniKernel.create()` 到 `close()` 全生命周期的踩坑点
逐个清偿，同时清偿审计发现的「声明未接线」新实例（#4/#5/#7 与 M9/M19/M23 同病）。

**为什么不做的**：OTEL 投影（N14 触发未到）、模型路由深校验（#12，登记）、配置文件
自动加载进 embed（#14，违背「内核不读宿主文件」的库语义——文档明示 + 桥接示例）。

## 2. 里程碑设计（M115–M119，方案细节见 [PLAN-2026-11-R20.md](PLAN-2026-11-R20.md)）

| 里程碑 | 一句话 | 预估 |
| ---- | ---- | ---- |
| M115 厂商一键接线 | `model: 'deepseek'` 字符串快捷 → 预设解析 + env/providerKeys fail-closed + 适配器构造 | ~+90 |
| M116 close 生命周期收口 | cancel → drain（有界等待）→ flush + closed 守卫 | ~+45 |
| M117 配置孤儿清偿 | interjection 判定器接线（配置词表 → Agent.classifyInterjection → embed 透出）+ mcpServers env/cwd 文件面 + 幽灵键删除 | ~+80 |
| M118 配置错误自愈 | did-you-mean + 机读出口指引 + FileConfig 类型补全 + ROUTER_STRATEGIES 单源 + modelRouter 覆盖告警 | ~+60 |
| M119 文档账实清偿 | API.md §1 坏 import/形状漂移/诚实边界 + 文案旧名 ×4 + 示例 | ~+15 |

预算红线：166,780 / 167,000 余量 220 行；预估净 +290 ⇒ cap 167,000 → 167,500
（决策日志随注册 commit 记账；交换条件：五项全有专属判据，不以删功能换数字）。

## 3. 顺序与提交

docs(research) 注册 → M115 → M116 → M117 → M118 → M119 → RESIDUAL 刷新 →
review 收口 → release alpha.34。每步 `npm run verify` 全绿。

## 4. 诚实边界

- M115 快捷串只覆盖「预设 + env/providerKeys」主流形状；自定义网关仍走
  `new OpenAiCompatibleModel({...})`（快捷串不承载全部适配器参数——那是端口构造器的职责）。
- M116 drain 是**有界等待**：超时（缺省 10s）落 warn 继续收口——close 的契约是
  「尽力收尾」不是「无限等挂死回合」；工具看门狗（600s）之外不设第二套长等待。
- M117 classifyInterjection 是**判定能力透出**（宿主拿判定结果自决「并入 vs 新任务」），
  内核不在主循环里自动改道——插话分流的产品语义属宿主编排（H 口径延伸）。
- M119 文档门禁是字符串机检（弱检出力，R7 教训在案）——配合 m115/m117 行为判据承重。
