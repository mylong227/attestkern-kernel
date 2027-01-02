# 审批与隔离（policy-safety）

## 责任

在副作用前核对权限、审批规则和沙箱决定。

## 不变量

拒绝优先于询问，询问优先于允许。缺少审批回调时不得自动同意。审批通过后沙箱仍能拒绝。端口故障不得被当作放行。

审批挂起项携带[统一审批摘要](../../src/contracts/ports/runtime/approval/approvalSummary.ts)（SA-02）：意图 → 效应类映射只有[一份](../../src/contracts/ports/security/contextTaint/toolEffectClasses.ts)，审计 step-up 与审批摘要同口径；维度轴（只读 / 联网 / 落盘 / 改状态）各自独立判断，不压成单一「只读/风险」枚举。恢复时原子校验令牌、参数摘要、有效期（`expiresAtMs` 逾期拒绝）与授权策略版本（策略变化即拒绝重新审批）；同一请求的并发决定只允许一次有效消费。

## 入口

从顶层使用 `RuleApproval`、`PolicySandbox`。规则匹配见 `src/kernel/adapters/approval/ruleApproval.ts`，组合约束见 `src/kernel/security/adapterCombinationGuard.ts`。

仓内装配入口 [PolicySafetyContribution.bind](../../src/kernel/security/policySafetyContribution.ts) 需要审批、沙箱和策略快照构建器。每个运行时单独创建污染评估、证明、委托链和快照标识服务。审批或沙箱缺少判定方法时拒绝启动。

[AgentPolicyInstaller](../../src/kernel/security/install/agentPolicyInstaller.ts) 在启动时装配代理的安全策略。相对策略路径通过工作区解析器检查，关闭 CapFlow 时仍限制路径，但不加载策略文件。父级和子代复用同一个评估器，新的宿主独立创建台账。代理端点只允许在本次启动的副本上写回端口与令牌。见[真实委派测试](../../tests/unit/config/configConsumers.test.ts)。

## 配置

宿主显式传入 `approvals` 与 `sandbox`。缺省审批拒绝。`PolicySandbox` 的 `allowCommands: false` 禁止命令，不提供操作系统隔离。

[访问策略](../../src/kernel/config/slices/accessPolicySlice.ts)在启动时校验权限规则、角色、校准、信息流和网络策略。权限裁决必须是字符串，单条规则至少要有一个约束。文件不能注入出站回调或已解析的网络策略。代理模式要求有效端口，运行时仍需代理令牌。

[工具防护](../../src/kernel/config/slices/toolSafetySlice.ts)负责 SDK 的上下文隔离、提示注入防护和自验证。关闭策略时仍检查显式传入的参数。未传字段保留原消费者的默认行为。

## 测试

验证规则顺序、命令边界、危险组合拒绝和无副作用。

```sh
npm test -- tests/property/approvalPriority.property.test.ts tests/contract/adapterCombinationGuard.test.ts tests/contract/agentGateContract.test.ts tests/unit/capabilityPorts.test.ts
```
