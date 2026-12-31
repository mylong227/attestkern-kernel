/**
 * 回合完成闸门的**装配工厂**（2026-09-26 审计 A1 收口）。
 *
 * 为什么单独成一处：闸门要按运行期事实在两种实现之间挑一个，而这段判断放进 `Agent.buildTurnRunner`
 * 会把该方法的函数体推过门禁上限。工厂只做**选择**，不做执行（执行在 `TurnEndCompletionGate`）。
 *
 * 两种来源与口径：
 *  1. **写时自验证已启用**（工具端口是 `SelfVerifyingToolPort`，暴露 `lastFailure`）⇒ 直接读它的
 *     已有结论：零额外开销，任何时机都可问（`kind: 'status'`）；
 *  2. 显式开启自验证且没有写时结论 ⇒ 回合末尾经受控执行器验证（`kind: 'turn-end'`）。
 *
 * 接线：本类实现端口 `ports/runtime/completionGate.ts` 的 `CompletionGateFactory`，由**组合根**
 * （`composition/runtime.ts`）注入到运行时字段 `runtime.completionGateFactory`；core 只调用端口、
 * 不 import 本模块（否则一次接线就会同时踩出 core→adapters 与 adapters→core 两条违规）。
 */

import type { CompletionGate } from '../../../../contracts/ports/runtime/completionGate/completionGate.ts';
import type { CompletionGateContext } from '../../../../contracts/ports/runtime/completionGate/completionGateContext.ts';
import { SelfVerifyPolicy } from './selfVerifyPolicy.ts';
import { TurnEndCompletionGate } from './turnEndCompletionGate.ts';
import type { VerificationBudget } from './verificationBudget.ts';
import type { TestCommandRunner } from '../../../../contracts/ports/runtime/testCommandRunner.ts';

/**
 * 完成闸门装配工厂（无状态），实现端口 {@link CompletionGateFactory}。
 * 依赖类型即端口契约 `CompletionGateContext`——core 传什么这里就收什么，不多取一位。
 */
export class TurnCompletionGateFactory {
  /**
   * 按运行期事实选出闸门实现。
   * @param deps 工具端口、自验证声明与工作区根（端口契约，见 `ports/runtime/completionGate.ts`）。
   * @returns 闸门；显式退出、或探测不到测试命令时为 undefined（不设闸门）。
   */
  public static of(deps: CompletionGateContext, runner: TestCommandRunner, budget?: VerificationBudget): CompletionGate | undefined {
    const lastFailure = deps.tools.lastFailure;
    const source = deps.tools.verificationSource;
    if (source !== false && typeof lastFailure === 'function') {
      const read = source?.call(deps.tools);
      const assess: NonNullable<CompletionGate['assess']> = async (sessionId, signal) => {
        signal?.throwIfAborted();
        const current = read?.(sessionId, deps.workspaceRoot);
        const needsLedger = read && (!current || current.state === 'not-run');
        const failure = (await lastFailure.call(deps.tools, sessionId)) ?? (needsLedger ? await budget?.blocker(sessionId) : undefined);
        signal?.throwIfAborted();
        const blocked = Boolean(failure?.trim());
        return {
          blocker: current?.state === 'failed' && !blocked ? '[完成闸门] 写后自验证失败。' : failure,
          verification: current !== undefined && !(blocked && (current.state === 'passed' || current.state === 'not-run')) ? current : {
            schemaVersion: 1, source: 'legacy',
            state: blocked ? 'failed' : 'not-run',
            reason: blocked ? 'legacy-blocker' : 'no-current-evidence',
          },
        };
      };
      return {
        kind: 'status',
        observeRevision: deps.observeRevision,
        assess,
        verify: async (sessionId, signal) => (await assess(sessionId, signal)).blocker,
      };
    }
    const cfg = deps.selfVerify;
    if (cfg?.enabled !== true) {
      return undefined;
    }
    const policy = SelfVerifyPolicy.forWorkspace(deps.workspaceRoot, {
      ...(cfg.maxRunsPerSession === undefined ? {} : { maxRunsPerSession: cfg.maxRunsPerSession }),
      ...(cfg.cooldownMs === undefined ? {} : { cooldownMs: cfg.cooldownMs }),
      ...(cfg?.command !== undefined ? { command: cfg.command } : {}),
      ...(cfg?.timeoutMs !== undefined ? { timeoutMs: cfg.timeoutMs } : {}),
      ...(cfg?.maxOutputBytes !== undefined ? { maxOutputBytes: cfg.maxOutputBytes } : {}),
      ...(cfg?.maxDigestLines !== undefined ? { maxDigestLines: cfg.maxDigestLines } : {}),
    });
    if (policy === undefined) {
      return undefined;
    }
    return new TurnEndCompletionGate({
      policy, workspaceRoot: deps.workspaceRoot, runner, budget, observeRevision: deps.observeRevision,
    });
  }
}
