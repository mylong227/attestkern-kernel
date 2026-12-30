/**
 * Run Manifest 构建器（纯函数，无 IO）。
 *
 * 只对「工具名排序后的清单」和「提示原文」做哈希，不把提示原文写进清单：
 * 清单会随会话日志落盘并可能被 OTLP 导出，原文进遥测等于把用户输入带到观测后端。
 */
import { createHash } from 'node:crypto';
import { Shape } from '../../foundation/shape/shape.ts';
import { PolicyOrigin } from '../../foundation/policyOrigin.ts';
import { HistoryBranch } from '../../foundation/historyBranch.ts';
import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import type { OrganizationPolicyReference } from '../../contracts/ports/security/authzen/organizationPolicyReference.ts';
import type { SessionEvent } from '../../contracts/ports/runtime/event/sessionEvent.ts';
import type { RunManifest } from '../../contracts/ports/runtime/runManifest.ts';
import { API_VERSION } from '../../contracts/version.ts';
import type { BuildRunManifestInput } from "./runManifestBuilder/buildRunManifestInput.ts";
export type { BuildRunManifestInput } from "./runManifestBuilder/buildRunManifestInput.ts";

/**
 * Run Manifest 构建器。
 */
export class RunManifestBuilder {
  /**
   * 构造清单。
   * @param input 工作区/模型/工具/提示。
   * @returns 不可变清单。
   */
  public static build(input: BuildRunManifestInput): RunManifest {
    const tools = [...new Set(input.tools)].sort();
    return {
      schemaVersion: 1,
      harnessVersion: API_VERSION,
      startedAt: (input.now ?? new Date()).toISOString(),
      workspace: input.workspace,
      model: input.model,
      ...(input.reasoning !== undefined ? { reasoning: input.reasoning } : {}),
      planMode: input.planMode,
      exposureMode: input.exposureMode,
      toolCount: tools.length,
      toolHash: RunManifestBuilder.sha256(tools.join('\0')),
      toolNames: tools,
      promptHash: RunManifestBuilder.sha256(input.prompt),
      promptChars: input.prompt.length,
      ...(input.policySnapshotHash !== undefined
        ? { policySnapshotHash: input.policySnapshotHash }
        : {}),
    };
  }

  /** 受管历史只允许同一组织更新发布。检查每条证据，不能用最近的本地记录覆盖旧约束。 */
  public static assertOrganization(events: readonly SessionEvent[], current: OrganizationPolicyReference | undefined): void {
    for (const { type, payload } of events) {
      if (!Shape.isObject(payload)) continue;
      let origin: ReturnType<typeof PolicyOrigin.ofSnapshot>;
      if (type === 'audit' && Shape.isObject(payload.record) && payload.record.kind === 'policy_snapshot') {
        origin = PolicyOrigin.ofSnapshot(payload.record.snapshot);
      } else if ((type === 'effect' && payload.kind === 'parent-integration') ||
          (type === 'session_meta' && payload.kind === HistoryBranch.KIND)) {
        origin = PolicyOrigin.normalized(payload.organization);
      } else if (type === 'effect' && payload.kind === 'subagent-handoff') {
        origin = Shape.isObject(payload.handoff) ? PolicyOrigin.normalized(payload.handoff.policy) : undefined;
      } else continue;
      if (!origin || (origin !== 'unknown' && origin.source !== 'local' && origin.id !== current?.id)) {
        throw new AttestError(ErrorCode.PERMISSION_DENIED, '历史策略来源损坏或不属于当前组织');
      }
    }
  }

  /** 取上次实际使用的策略。旧存档仅有首回合清单时以它为准。 */
  public static previousPolicy(events: readonly SessionEvent[]): string | undefined {
    for (let i = events.length - 1; i >= 0; i--) {
      const event = events[i]!;
      if (event.type !== 'audit' && event.type !== 'session_meta') continue;
      const payload = event.payload;
      if (!Shape.isObject(payload)) continue;
      const record = payload.record;
      const hash = event.type === 'audit' && Shape.isObject(record) && record.kind === 'policy_snapshot'
        && Shape.isObject(record.snapshot) ? record.snapshot.snapshotHash
        : event.type === 'session_meta' && Shape.isObject(payload.manifest) ? payload.manifest.policySnapshotHash : undefined;
      if (typeof hash === 'string' && /^[a-f0-9]{64}$/u.test(hash)) return hash;
    }
    return undefined;
  }

  /**
   * 计算 sha256 十六进制。
   * @param text 输入文本。
   * @returns 64 位十六进制。
   */
  private static sha256(text: string): string {
    return createHash('sha256').update(text, 'utf8').digest('hex');
  }
}
