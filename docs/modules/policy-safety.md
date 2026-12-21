# 审批与隔离（policy-safety）

## 责任

在副作用前核对权限、审批规则和沙箱决定。

## 不变量

拒绝优先于询问，询问优先于允许。缺少审批回调时不得自动同意。审批通过后沙箱仍能拒绝。端口故障不得被当作放行。

## 入口

从顶层使用 `RuleApproval`、`PolicySandbox`。规则匹配见 `src/kernel/adapters/approval/ruleApproval.ts`，组合约束见 `src/kernel/security/adapterCombinationGuard.ts`。

## 配置

宿主显式传入 `approvals` 与 `sandbox`。缺省审批拒绝。`PolicySandbox` 的 `allowCommands: false` 禁止命令，不提供操作系统隔离。

## 测试

验证规则顺序、命令边界、危险组合拒绝和无副作用。

```sh
npm test -- tests/property/approvalPriority.property.test.ts tests/contract/adapterCombinationGuard.test.ts tests/contract/agentGateContract.test.ts
```
