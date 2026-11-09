# 效果日志与崩溃一致性（Effect Journal）

> **状态**：`@beta`。解决「`tool_call` 已落盘、`tool_result` 未落盘时崩溃，resume 不知道副作用是否发生」
> 的问题。默认：`Agent` 直构关，`OmniKernel.create()` 开（`effectJournal:false` 可关）。
> **判据**：`tests/unit/effectJournal.test.ts` + `tests/contract/auditWiring.test.ts`（效果文件落盘）。

## 1. 为什么需要

事件流只能证明「调用过」；它不能证明「调用的副作用是否发生」。对 `shell` / `write_file` /
`git push` 这类调用，崩溃后重跑可能双写。效果日志在**执行前**写 intent、**执行后**写 result：

```text
intent(effectId, toolCallId, toolName, effectClass, idempotencyKey?)
result(effectId, ok, detail?)
```

resume 时按 `toolCallId` 对账：

| 状态 | 条件 | 模型看到 |
| --- | --- | --- |
| `completed` | intent + result | `[effect: completed-without-result]`（事件缺失也不该重跑） |
| `retry_safe` | intent，无 result，`idempotent` + 幂等键 | `[effect: retry-safe-idempotent]` |
| `unknown` | intent，无 result，不可幂等 | `[effect: unknown-side-effect]`（先核对，不要盲目重试） |
| `none` | 无 intent（旧存档/纯读） | 通用「状态未知」文案 |

## 2. 效果类

| 工具 | 效果类 | 理由 |
| --- | --- | --- |
| `read_file` / `list_dir` / `grep` / `recall` | `pure` | 无副作用，不写日志 |
| `write_file` / `edit_file` / `apply_patch` | `idempotent` | 同参数同内容；带幂等键 |
| `shell` / `run_code` / 网络 / 删除 | `at_most_once` | 外部副作用不可撤销，默认不重试 |
| 其他未知工具 | `at_most_once` | 保守 |

`idempotencyKey = SHA-256(JCS(args))`（仅幂等类）。日志是 append-only JSONL，
路径 `<workspace>/.omniharness/effects/<session>.jsonl`，权限 0600。

## 3. 接线

- `StepToolExecutor`：pre 钩子通过后、任何执行路径（native / JS）之前 `begin`；
  执行结果/异常后 `finish`；取消路径不 `finish`（副作用可能已发生，留 intent 让 resume 对账）。
- `Agent.resume/fork`：`InterruptedToolCalls` 补录悬空调用时，用
  `EffectJournal.explain(callId)` 把「状态未知」细化为上表三档。
- `OmniKernel.create()` 缺省开；`Agent` 直构默认关（库级零行为）。

## 4. 诚实边界

- 不承诺外部系统「恰好一次」——只有当对端接受幂等键时，`retry_safe` 才真正安全；
- 日志与事件流是两个文件，崩溃窗口内可能一个有一个没有；对账策略是**保守**（unknown 不重跑）；
- 不自动重放/自动补偿；`compensable` 类只占位，当前无工具声明；
- 日志本身可被有写权限的攻击者篡改；需要密码学证据时用 AAT/回执链，不要把效果日志当审计链。
