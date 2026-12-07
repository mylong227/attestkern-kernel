import { createHash, randomBytes } from 'node:crypto';
import { ErrorCode, OmniError } from '../../contracts/errors/omniError.ts';
import type { PendingRequest, ResumeCommand } from '../../contracts/ports/runtime/agent.ts';

/**
 * 挂起请求的构造与校验（R1 单一实现）。
 *
 * resumeToken / payloadDigest 的生成规则收在这里：ToolGate 造、恢复入口校验，
 * 两处不得各写一份（第二份手写 = 收敛信号）。digest 稳定（同一现场同值），
 * token 每次挂起随机（防伪造恢复）。
 */
export class PendingRequestFactory {
  /** 纯静态类：禁止实例化——没有任何实例构造路径，v8 函数计数恒为未执行。 */
  /* v8 ignore next */
  private constructor() {}

  /**
   * 工具入参的稳定摘要（hex sha256；键序无关——键先排序再拼）。
   * @param args 工具入参（可为 undefined：按空对象摘要）。
   * @returns 64 位 hex 摘要。
   */
  public static digestOf(args: Record<string, unknown> | undefined): string {
    const keys = Object.keys(args ?? {}).sort();
    const canonical = keys
      .map((key) => `${key}=${JSON.stringify(args?.[key] ?? null)}`)
      .join('&');
    return createHash('sha256').update(canonical).digest('hex');
  }

  /**
   * 生成防伪造恢复令牌（16 字节 hex，单次挂起唯一）。
   * @returns hex 令牌。
   */
  public static newResumeToken(): string {
    return randomBytes(16).toString('hex');
  }

  /**
   * 构造审批挂起项。
   * @param input 会话与审批请求字段。
   * @returns 完整挂起项（含 digest 与 token）。
   */
  public static approval(input: {
    readonly requestId: string;
    readonly toolName: string;
    readonly target: string;
    readonly args: Record<string, unknown> | undefined;
  }): PendingRequest {
    return {
      requestId: input.requestId,
      kind: 'approval',
      toolName: input.toolName,
      target: input.target,
      payloadDigest: PendingRequestFactory.digestOf(input.args),
      createdAtMs: Date.now(),
      resumeToken: PendingRequestFactory.newResumeToken(),
    };
  }

  /**
   * 校验恢复命令与挂起现场匹配：令牌一致 + override 动作必须带参数。
   * @param pending 挂起项。
   * @param command 恢复命令。
   * @throws OmniError(RESUME_INVALID) 令牌不符或 override 缺参数。
   */
  public static assertResumeMatches(pending: PendingRequest, command: ResumeCommand): void {
    if (command.resumeToken !== pending.resumeToken) {
      throw new OmniError(ErrorCode.RESUME_INVALID, 'resumeToken 不符：恢复命令可能伪造或针对旧挂起现场');
    }
    if (command.action === 'override' && (command.overrideArgs === undefined || Object.keys(command.overrideArgs).length === 0)) {
      throw new OmniError(ErrorCode.RESUME_INVALID, `override 恢复必须携带 overrideArgs（requestId=${pending.requestId}）`);
    }
    if (command.action !== 'override' && command.overrideArgs !== undefined) {
      throw new OmniError(ErrorCode.RESUME_INVALID, `非 override 恢复不得携带 overrideArgs（requestId=${pending.requestId}）`);
    }
  }
}
