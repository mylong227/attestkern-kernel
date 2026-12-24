# 审批与隔离（policy-safety）

## 责任

在副作用前核对权限、审批规则和沙箱决定。

## 不变量

拒绝优先于询问，询问优先于允许。缺少审批回调时不得自动同意。审批通过后沙箱仍能拒绝。端口故障不得被当作放行。

## 入口

从顶层使用 `RuleApproval`、`PolicySandbox`。规则匹配见 `src/kernel/adapters/approval/ruleApproval.ts`，组合约束见 `src/kernel/security/adapterCombinationGuard.ts`。

仓内装配入口 [PolicySafetyContribution.bind](../../src/kernel/security/policySafetyContribution.ts) 需要审批、沙箱和策略快照构建器。每个运行时单独创建污染评估、证明、委托链和快照标识服务。审批或沙箱缺少判定方法时拒绝启动。

[AgentPolicyInstaller](../../src/kernel/security/install/agentPolicyInstaller.ts) 在启动时装配代理的安全策略。相对策略路径通过工作区解析器检查，关闭 CapFlow 时仍限制路径，但不加载策略文件。父级和子代复用同一个评估器，新的宿主独立创建台账。代理端点只允许在本次启动的副本上写回端口与令牌。见[真实委派测试](../../tests/unit/config/configConsumers.test.ts)。

## 配置

宿主显式传入 `approvals` 与 `sandbox`。缺省审批拒绝。`PolicySandbox` 的 `allowCommands: false` 禁止命令，不提供操作系统隔离。

## 测试

验证规则顺序、命令边界、危险组合拒绝和无副作用。

```sh
npm test -- tests/property/approvalPriority.property.test.ts tests/contract/adapterCombinationGuard.test.ts tests/contract/agentGateContract.test.ts tests/unit/capabilityPorts.test.ts
```
