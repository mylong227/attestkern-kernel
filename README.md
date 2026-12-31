# AttestKernel

> **可嵌入的 agent 内核：可审计、fail-closed、模型中立。**
> 模型是大脑，内核是中枢神经系统，应用只是壳。

AttestKernel 是一个不依赖 CLI / Web / TUI 的 agent 内核。宿主把 `ModelPort` 与工作区交给它，
就能得到一条可回放、可拦截、可复核的 agent 主循环。

## 四个不变量

| 不变量 | 含义 |
| --- | --- |
| **可审计** | 会话事件 append-only、按 `seq` 回放；动作级签名回执链（JCS + SHA-256 + 可选 RFC3161 锚定 + 独立复核器）；执行证书绑定事件 Merkle 根 |
| **fail-closed** | 审批和提权缺省拒绝。沙箱探测失败时继续执行工作区路径策略并禁用命令。自动验证须获授权且实际使用系统沙箱包装 |
| **模型中立** | 只认 `ModelPort`；OpenAI 兼容 / Anthropic / llama.cpp / 自写适配器同权 |
| **可嵌入** | 无 CLI 依赖；`AttestKernel.create()` 一次装配，或 `ConfigFactory + Runtime + Agent` 手动接线 |

## 安装

```bash
npm i @attestkern/kernel@alpha
```

运行已编译的包需要 Node.js ≥ 22.14（使用 `node:sqlite`）。

## 快速开始

```js
import { AttestKernel } from '@attestkern/kernel';

const kernel = await AttestKernel.create({
  workspaceRoot: process.cwd(),
  model, // 任意 ModelPort；缺省 MockModel（零凭据）
  receipts: { persist: true }, // 可选：回执链落盘，重启续写
  // workbench: true, // 可选：工作台 opt-in，缺省不监听端口
});

const result = await kernel.runTask('把端口改成 8787');
console.log(result.finalText, kernel.capabilities());
await kernel.close(); // 幂等：取消在跑回合 → 有界 drain → 关 MCP/插件/LSP → 落回执 → 关工作台
```

源码开发、示例和 `npm run verify` 使用 Node.js 22.18+ LTS 或 24 LTS。仓库脚本直接执行 TypeScript。

```bash
npm ci
npm run build
node examples/embed.mjs      # 一次接入
node examples/headless.mjs   # 手动挑六个端口
```

`examples/headless.mjs` 展示最小接线：`ConfigFactory.build({ workspaceRoot, model, storage, events, approvals, sandbox })`
→ `Runtime.createRuntime(config)` → `new Agent(runtime).runTask(prompt)`。

## 架构速览

```text
entry（src/*.ts 公开入口）
  └─ kernel（主循环 / 上下文 / 工具 / 门禁 / 存储 / 组合根 / 适配器）
       └─ protocols（MCP / ACP / AG-UI）
            └─ contracts（端口 / 类型 / 错误 / schema；零实现）
```

一次任务的主链：

```text
Agent.runTask
 └─ SessionStateStore（会话级状态：前缀计量 / 工具稳定集）
     └─ TurnRunner（回合：预算 / 完成闸门 / 读数）
         └─ StepRunner（上下文投影 → 模型 → 工具批）
             └─ StepToolExecutor（ToolGate → 沙箱 → 执行 → 事件）
```

详见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

## 公开 API

顶层唯一稳定入口是 `@attestkern/kernel`（`src/index.ts`），当前 **60 / 60** 个符号，
按职责分为：组合根（`AttestKernel` / `Runtime` / `ConfigFactory`）、主循环（`Agent`）、
端口（`ModelPort` / `ToolPort` / `StoragePort` / `ApprovalPort` / `SandboxPort` …）、
默认适配器（`MockModel` / `OpenAiCompatibleModel` / `AnthropicModel` / `MemoryStorage` /
`JsonlStorage` / `AutoApproval` / `DenyApproval` / `RuleApproval` / `PolicySandbox` …）、
回执审计（`ReceiptChain` / `AuditPacks` / `JoseReceiptSigner`）。

以下子路径按用途提供。新接入优先使用顶层已有的接口；已移除的旧入口与替代路径见[已退役入口](docs/API.md#已退役入口alpha66-之后)。

```text
@attestkern/kernel/embed            AttestKernel、选项与句柄类型、A2A 协议与名片验证、文件租约、工作流
@attestkern/kernel/tools            内置工具实现
@attestkern/kernel/receipts         回执链 / JCS / 审计包完整面
@attestkern/kernel/sandbox          沙箱实现与隔离阶梯
@attestkern/kernel/governance       出处出证 / 策略快照 / 记忆治理 / 长期运行遥测
@attestkern/kernel/mcp              MCP 客户端/服务端装配
@attestkern/kernel/agui             AG-UI HTTP/SSE 适配
@attestkern/kernel/workbench        工作台 HTTP/SSE 桥
@attestkern/kernel/workbench-view   浏览器端状态投影（零 node:）
@attestkern/kernel/maintenance      检查点迁移 / 会话保留 / 临时产物清扫
@attestkern/kernel/eval             评测口径库
@attestkern/kernel/attestError.js     错误目录兼容入口
```

完整签名、配置字段与错误码见 [docs/API.md](docs/API.md)；安全边界见 [docs/SECURITY.md](docs/SECURITY.md)；
默认会话和未指定路径的长期记忆保存在内存；需要重启恢复时显式注入持久存储。
配置/存储/排障见 [docs/OPERATIONS.md](docs/OPERATIONS.md)。

## 开发

```bash
npm ci
npm run test:fast       # 本地先查启动、审批、存储、回放和回执等关键行为
npm run verify          # 一键机检（8 阶段 / 23 项叶子检查）
npm run drift:check     # 漂移预算：20 项指标（风险项只降不升）
npm run conformance:run # 官方 MCP 2026-07-28 conformance 实机矩阵 + 固定哈希基线守卫
npm run bench:behavior  # 行为基准：40 个 fixture 摘要 + 参考解自检（CI 跑；不测模型质量）
npm run boundary:check  # 分层边界（contracts 叶子 / protocols 单一支撑面）
npm run arch:check      # 依赖图：零运行时环 + 跨层边合法 + 文档快照一致
npm run wiring:check    # 接线审计：入口完整 / 零入边落账 / 文档路径不悬空
npm run offpath:check   # 默认路径外文件逐文件登记（未登记即红）
npm run api:check       # 顶层公开面 60 + 全部 13 个公开入口 golden 快照
npm run config:consumer:check # 每个已迁 slice 字段有真实 consumer（拦孤儿字段半接线）
npm test                # 单元 / 契约 / 属性测试
npm run stress          # 压力套件（独立配置）
npm run coverage        # v8 覆盖率地板
npm run native:parity   # 原生-TS 工具差分矩阵（Rust 真源对等）
npm run native:check    # 原生契约检查（attestkern_napi ABI）
npm run clean:tsc # 干净检出编译（发布前跑）
npm run sandbox:canary  # 真实沙箱 canary（无 docker 时明确 SKIP）
```

工程纪律与防漂移规则见 [docs/CONVERGENCE.md](docs/CONVERGENCE.md)，
编码规范见 [AGENTS.md](AGENTS.md)。修改代码或文档前先读这两份。

## 文档

| 文档 | 内容 |
| --- | --- |
| [ARCHITECTURE](docs/ARCHITECTURE.md) | 分层、组合根、主循环、会话/回合/步、扩展点、不变量 |
| [API](docs/API.md) | 公开符号、子路径、配置、端口契约、回执 API |
| [SECURITY](docs/SECURITY.md) | 威胁模型、门禁链、沙箱、审计/回执、污点与数据流 |
| [OPERATIONS](docs/OPERATIONS.md) | 配置、存储布局、可观测性、故障处置、维护 |
| [BOUNDARY](docs/BOUNDARY.md) | 分层边界规则与发布边界 |
| [WIRING](docs/WIRING.md) | 零入边处置台账 |
| [CONVERGENCE](docs/CONVERGENCE.md) | 防漂移预算、结构规则、迁移顺序 |
| [RELEASE](docs/RELEASE.md) | 版本与发布流程 |
| [模块手册](docs/modules/README.md) · [架构决策](docs/adr/README.md) | 各模块的职责、入口和设计依据 |
| [配置归属](docs/CONFIG_OWNERSHIP.md) · [静态服务复核](docs/STATIC_REVIEW.md) | 配置读取路径、共享状态与例外 |
| [公开入口](docs/API_CONSUMERS.md) · [协议兼容](docs/PROTOCOL_COMPATIBILITY.md) | 接口使用与退役记录、协议支持范围 |
| [性能基线](docs/PERFORMANCE_BASELINE.md) · [优化待办](docs/OPTIMIZATION_BACKLOG.md) | 性能对照、后续工作与验收条件 |

历史记录见[第一阶段修复与验收](history/REMEDIATION_RESULTS.md)、[P1 四批设计与实施](history/p1/README.md)、[alpha.67 发布后审查](history/CR_2026-12-31.md)及[修复说明](history/CR_2026-12-31_FIXES.md)。

## 与宿主应用的关系

```text
宿主应用（CLI / Web / Desktop）──依赖──▶ AttestKernel（本仓）
                                        contracts + kernel + protocols
```

依赖方向只有 app → kernel → contracts；内核独立 semver，宿主钉版本跑回归。

## License

Apache-2.0。见 [LICENSE](LICENSE) 与 [NOTICE](NOTICE)。
