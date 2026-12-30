import { createHash } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import type { StoragePort } from '../../contracts/ports/memory/storage/storagePort.ts';
import type { SubagentHandoff } from '../../contracts/ports/subagent/subagentHandoff.ts';
import type { IntegrationRequest } from '../../contracts/ports/runtime/completionGate/integrationRequest.ts';
import type { WorkflowIsolation } from '../autonomy/workflowIsolation.ts';
import { IntegrationTree } from '../autonomy/workflowIsolation/integrationTree.ts';
import { Shape } from '../../foundation/shape/shape.ts';
import { PolicyOrigin } from '../../foundation/policyOrigin.ts';
import type { OrganizationPolicyReference } from '../../contracts/ports/security/authzen/organizationPolicyReference.ts';
import { RunManifestBuilder } from '../core/runManifestBuilder.ts';
import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import { VerificationScope } from '../../foundation/verificationScope.ts';
import { BoundedFileObserver } from '../util/boundedFileObserver.ts';
import { WorkspaceGuard } from '../util/api/workspace.ts';

/** 只从父存储恢复候选。文件路径由任务号推导，内容与路径集合分别核对。 */
export class IntegrationCandidates {
  private readonly files = new BoundedFileObserver();
  private readonly workspace: WorkspaceGuard;
  public constructor(private readonly root: string, private readonly storage: StoragePort,
    private readonly current?: OrganizationPolicyReference) {
    this.workspace = new WorkspaceGuard(root);
  }

  public async read(parent: string, taskId: string): Promise<SubagentHandoff | undefined> {
    if (!parent.trim() || !/^[\w-]{1,160}$/u.test(taskId) || taskId === parent) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, '无效的父会话或候选任务编号');
    }
    const events = await this.storage.load(taskId);
    RunManifestBuilder.assertOrganization(events, this.current);
    const event = events.findLast(item => item.type === 'effect' && Shape.isObject(item.payload)
      && item.payload['kind'] === 'subagent-handoff');
    if (!event || event.sessionId !== taskId || !Shape.isObject(event.payload)) return undefined;
    const value = event.payload['handoff'];
    if (!Shape.isObject(value) || value['schemaVersion'] !== 1 || value['taskId'] !== taskId
        || value['parentSessionId'] !== parent || !Shape.isObject(value['workspace'])
        || !Shape.isObject(value['changes']) || !PolicyOrigin.normalized(value['policy'])) return undefined;
    return value as unknown as SubagentHandoff;
  }

  public async stage(parent: string, request: IntegrationRequest, target: Pick<WorkflowIsolation, 'allocation' | 'patch' | 'stage'>) {
    const tasks = new Set<string>();
    const paths = new Set<string>();
    const recovery: string[] = [];
    const baseline = target.allocation;
    if (!baseline || !request.tasks.length || request.tasks.length > VerificationScope.MAX_PATHS) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, '集成任务数非法或基线不可用');
    }
    let remaining = IntegrationTree.MAX_BYTES;
    for (const { taskId, dependsOn } of request.tasks) {
      if (tasks.has(taskId) || (dependsOn && (dependsOn.length > tasks.size || dependsOn.some(id => !tasks.has(id))))) {
        throw new AttestError(ErrorCode.CONFLICT, '集成任务重复或依赖顺序不完整');
      }
      const record = await this.read(parent, taskId);
      if (!record || record.persisted !== true || record.outcome !== 'completed' || record.release !== 'released'
          || record.readOnlyReason || record.workspace.kind !== 'worktree' || record.changes.state !== 'complete'
          || record.workspace.parentRevision !== baseline.digest || record.workspace.parentHead !== baseline.head
          || record.workspace.childHead !== baseline.head) {
        throw new AttestError(ErrorCode.CONFLICT, '候选未完整交接或父工作区已变化，请在当前基线上重新生成');
      }
      const candidate = record.changes;
      if (!Array.isArray(candidate.paths) || !candidate.paths.length || candidate.paths.length + paths.size > VerificationScope.MAX_PATHS) {
        throw new AttestError(ErrorCode.INVALID_ARGUMENT, '候选路径清单不完整或超限');
      }
      for (const path of candidate.paths) {
        this.checkPath(path);
        if (paths.has(path) || baseline.paths.includes(path)) {
          throw new AttestError(ErrorCode.CONFLICT, '候选路径冲突：' + path);
        }
        paths.add(path);
      }
      const relative = '.attestkern/subagent-patches/' + taskId + '.patch';
      if (candidate.patchPath !== relative) throw new AttestError(ErrorCode.CONFLICT, '补丁保存位置不匹配');
      const file = this.workspace.resolveSafe(relative);
      const stat = lstatSync(file, { bigint: true });
      if (!stat.isFile() || stat.nlink !== 1n || !Number.isSafeInteger(candidate.bytes) || candidate.bytes !== Number(stat.size)
          || stat.size > remaining || realpathSync(file) !== resolve(realpathSync(this.root), relative)) {
        throw new AttestError(ErrorCode.CONFLICT, '补丁大小或存储身份变化');
      }
      const patch = await this.files.read(file, stat, remaining);
      if (!patch || createHash('sha256').update(patch).digest('hex') !== candidate.digest) {
        throw new AttestError(ErrorCode.CONFLICT, '补丁摘要不匹配');
      }
      remaining -= Number(stat.size);
      const actual = target.stage(patch);
      if (actual.length !== paths.size || actual.some(name => !paths.has(name))) {
        throw new AttestError(ErrorCode.CONFLICT, '组合补丁实际路径与交接清单不一致');
      }
      recovery.push(relative);
      tasks.add(taskId);
    }
    const changed = [...paths].sort();
    for (const path of request.additionalPaths ?? []) {
      this.checkPath(path);
      paths.add(path);
    }
    const patchId = createHash('sha256').update(target.patch).digest('hex');
    const id = VerificationScope.digest(JSON.stringify([parent, baseline.digest, [...tasks], patchId]));
    return { id, tasks: [...tasks], paths: changed, coverage: [...paths].sort(), patchId, baseline: baseline.digest, recovery };
  }

  private checkPath(path: string): void {
    if (typeof path !== 'string' || !path || /[\\:\x00-\x1f]/u.test(path)
        || path.split('/').some(part => !part || part === '.' || part === '..' || /^\.(git|attestkern(?:-.*)?)$/iu.test(part))) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, '不支持的集成路径');
    }
    this.workspace.resolveSafe(path);
  }
}
