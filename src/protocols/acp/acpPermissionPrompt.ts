import { createHash } from 'node:crypto';
import type { ApprovalRequest } from '../../contracts/ports/runtime/approval/approvalRequest.ts';
import { Canonical } from '../../foundation/canonical.ts';
import type { AcpPermissionOption, AcpPermissionOutcome, AcpPermissionRequest } from './acpProtocol.ts';
import { AcpValidation } from './acpValidation.ts';

/** 单次审批的显示内容与记忆规则。记忆键始终使用完整参数。 */
export class AcpPermissionPrompt {
  private static readonly MAX_RAW_INPUT_BYTES = 8 * 1024;
  public readonly memoryKey: string;

  public constructor(private readonly request: ApprovalRequest) {
    const canonical = Canonical.stableStringify(request.args ?? {});
    const digest = createHash('sha256').update(canonical, 'utf8').digest('hex');
    this.memoryKey = `${request.toolName}\u0000${digest}`;
  }

  public message(sessionId: string, id: number): AcpPermissionRequest {
    const { toolName, target, args } = this.request;
    return {
      sessionId,
      toolCall: {
        toolCallId: `perm-${String(id)}`,
        title: `${toolName}: ${target}`,
        name: toolName,
        kind: 'other',
        status: 'pending',
        ...(args !== undefined ? { rawInput: AcpPermissionPrompt.rawInputOf(args) } : {}),
      },
      options: this.options(),
    };
  }

  /** 仅当目标可辨识时允许用户选择总是允许。 */
  private options(): readonly AcpPermissionOption[] {
    const target = this.request.target.trim();
    const allowAlways = target !== '' && target !== this.request.toolName;
    return [
      { optionId: 'allow-once', name: `允许一次`, kind: 'allow_once' },
      ...(allowAlways
        ? [{ optionId: 'allow-always', name: `总是允许`, kind: 'allow_always' as const }]
        : []),
      { optionId: 'reject-once', name: `拒绝`, kind: 'reject_once' },
      { optionId: 'reject-always', name: `总是拒绝`, kind: 'reject_always' },
    ];
  }

  public static remember(outcome: AcpPermissionOutcome, offered: readonly string[]): boolean {
    return AcpValidation.isAlwaysOption(outcome) && outcome.outcome === 'selected' && offered.includes(outcome.optionId);
  }

  /** 超限只截断展示的 UTF-8 预览。无法序列化时显式标记。 */
  private static rawInputOf(args: Readonly<Record<string, unknown>>): unknown {
    let text: string;
    try {
      text = JSON.stringify(args) ?? '{}';
    } catch {
      // 循环引用等不可序列化载荷：只报事实，不做深拷贝（绝不因弹窗构造打断审批链）。
      return { truncated: false, unserializable: true };
    }
    const bytes = Buffer.byteLength(text, 'utf8');
    if (bytes <= AcpPermissionPrompt.MAX_RAW_INPUT_BYTES) return args;
    return {
      truncated: true,
      bytes,
      preview: AcpPermissionPrompt.utf8Within(text, AcpPermissionPrompt.MAX_RAW_INPUT_BYTES),
    };
  }

  /**
   * 按 UTF-8 字节截断文本（不切断多字节序列；尾部的替换符逐个剔除）。
   * @param text 原文本。
   * @param maxBytes 字节上限。
   * @returns 截断后的文本。
   */
  private static utf8Within(text: string, maxBytes: number): string {
    let sliced = Buffer.from(text, 'utf8').subarray(0, maxBytes).toString('utf8');
    while (sliced.endsWith('\uFFFD')) sliced = sliced.slice(0, -1);
    return sliced;
  }
}
