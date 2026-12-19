# 随包出厂的技能语料（defaults/skills/）

本目录存放 AttestKernel 随 npm 包发布的**内置技能语料**（`package.json` 的 `files` 已包含 `defaults`）。
它是数据文件，不是仓库级开发代理的自动加载配置；开发本仓时必须读取的规范是仓库根 `AGENTS.md` 和 `.agents/skills/coding-style/SKILL.md`。

## `harness-core.json`

格式为 `AttestConfig.skills` 可接受的 `SkillEntry[]` 包装形态：外层 `{"skills": [...]}`，每条包含非空的 `name`、`description`、`instructions`，可选 `tags`。
由宿主/内核读取后按普通技能使用；加载、归一化、验签与信任判定见 `src/kernel/skill/`（`SkillRegistry`、`SkillManifestSigner` 及其相关类型），不要从本目录推断存在一个独立的 `attestkern --skills` CLI——当前 `package.json` 没有 `bin`，本仓 Rust CLI 也不是该技能加载入口。

本版 `harness-core.json` 有 **14 条**技能：

| 名称 | 关注点 |
| ---- | ------ |
| `attestkern-coding-standard` | 项目代码标准精简版：对象/内聚、静态 vs 实例、模块边界、配置单源、过渡期规则 |
| `attestkern-production-grade` | 完成/失败面/可观测/可复现/判据即交付 |
| `attestkern-gate-runner` | `npm run verify` 与分项定位；步骤以 `package.json` 为准，不复制会过期的清单 |
| `attestkern-two-gate-rule` | 新检索路线先否决器、再同语料 A/B 的实证判据 |
| `attestkern-port-adapter-wiring` | 新能力接入：真实端口/owner 模块/适配器/配置 slice/显式安装；迁移期最小接线 |
| `attestkern-tool-registration` | 新工具注册与互相独立的安全策略轴（不得压成一个只读/风险枚举） |
| `attestkern-sandbox-approval-tiers` | sandbox / approval / escalation 三轴与 fail-closed |
| `attestkern-context-compaction` | 压缩确定性、载荷预算、前缀稳定 |
| `attestkern-eval-authoring` | 可信评测：硬判定、确定性、诚实口径、探针不自带副本 |
| `attestkern-strict-typescript-esm` | NodeNext/`.ts` 导入/精确可选/数组与 Map 缺失分支 |
| `attestkern-failure-handling` | fail-closed、可观测降级、禁止空结果假成功 |
| `attestkern-workbench-protocols` | Workbench 与 ACP/AG-UI/MCP HTTP 的事件、鉴权与视图边界 |
| `attestkern-repo-map-recall` | repo-map 检索的已证伪路线、候选池诊断和口径纪律 |
| `attestkern-dependency-policy` | 依赖准入、contracts 纯净、可选依赖缺失不得 fail-open |

## 维护约定

- 技能是**随包语料**，其中规范口径必须与仓库根 `AGENTS.md`、`.agents/skills/coding-style/SKILL.md` 同步；两者冲突时以仓库根规范为准。修改规则/技能时同一变更内更新本文件中的名称/数量/说明，避免再复制过期的步骤、命令或文档路径。
- 不引用不存在或已退役的文档为活证据；历史研究结论若仍需保留，应说明来源已归档、从 Git 历史查阅，不把旧路径当当前事实。
- 修改后用实际测试验证，例如 `npx vitest run tests/unit/skillRetriever.test.ts tests/unit/skillManifestTrust.test.ts`，并在提交前跑完整 `npm run verify`。
- 技能中的行为约束是给使用本内核的代理的指令/声明，不是自动执行的安全机制；真正不可回归的安全/不变量仍需对应代码、校验器与测试保证。
