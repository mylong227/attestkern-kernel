import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import type { AgentResult } from '../../contracts/ports/runtime/agent/agentResult.ts';
import type { ForkPoint } from '../../contracts/ports/runtime/agent/forkPoint.ts';
import type { HostIds } from '../../contracts/ports/host/hostIds.ts';
import { Shape } from '../../foundation/shape/shape.ts';
import type { Agent } from '../composition/agent.ts';
import type { AttestKernelSession } from './attestKernelTypes/attestKernelSession.ts';
import type { AttestSessionAttachments } from './attestKernelTypes/attestSessionAttachments.ts';
import type { KernelShutdown } from './kernelShutdown.ts';
import { TaskError } from './taskError.ts';
import type { TaskResult } from './taskResult.ts';

const nonBlank = Shape.matching(/\S/u);
const attachmentKeys = ['images', 'files'] as const;
const restoreKeys = ['label', 'previewId', 'paths'] as const;

/** 会话业务组：宿主只传业务意图，编号、游标、活动回合绑定与关停检查留在内核。 */
export class KernelSessionTasks {
  public constructor(
    private readonly shutdown: Pick<KernelShutdown, 'assertOpen'>,
    private readonly agent: Pick<Agent, 'sessionView' | 'forkPoints' | 'forkAt' | 'fork' | 'classifyInterjection' | 'steer'
      | 'activeTurnId' | 'previewRollback' | 'previewFiles' | 'restoreFiles' | 'rollback'>,
    private readonly ids: Pick<HostIds, 'next'>,
    private readonly results: Pick<TaskResult, 'project'>,
    private readonly execute: (sessionId: string | undefined, run: () => Promise<AgentResult>) => Promise<AgentResult>,
  ) {}

  /** 仅把绑定后的操作交给应用；内部实例不作为属性或原型暴露。 */
  public bind(): AttestKernelSession {
    const { agent } = this;
    return Object.freeze<AttestKernelSession>({
      view: sessionId => this.guard(sessionId, () => agent.sessionView(sessionId)),
      forkPoints: sessionId => this.guard(sessionId, () => agent.forkPoints(sessionId)),
      fork: (async (sessionId: string, promptOrPoint: string | { readonly at?: unknown }, options?: AttestSessionAttachments) => {
        if (typeof promptOrPoint !== 'string') {
          const at = promptOrPoint?.at;
          if (!Shape.isObject(at) || !('seq' in at)) {
            throw new TaskError(new AttestError(ErrorCode.INVALID_ARGUMENT, '分叉点必须来自 forkPoints 的结果'), sessionId);
          }
          return this.guard(sessionId, () => agent.forkAt(sessionId, at as unknown as ForkPoint));
        }
        if (!promptOrPoint.trim()) {
          throw new TaskError(new AttestError(ErrorCode.INVALID_ARGUMENT, '分叉提示词不能为空'), sessionId);
        }
        const { images, files } = attachments(options, sessionId);
        return this.guard(sessionId, async () => this.results.project(
          await this.execute(sessionId, () => agent.fork(sessionId, promptOrPoint, images, files)),
        ));
      }) as AttestKernelSession['fork'],
      classify: (sessionId, text) => this.guard(sessionId, () => {
        if (typeof text !== 'string' || !text.trim()) throw new AttestError(ErrorCode.INVALID_ARGUMENT, '待预判的文本不能为空');
        return agent.classifyInterjection(sessionId, text);
      }),
      steer: (sessionId, text, options) => this.guard(sessionId, () => {
        if (typeof text !== 'string' || !text.trim()) throw new AttestError(ErrorCode.INVALID_ARGUMENT, '补充要求不能为空');
        const { images, files } = attachments(options, sessionId);
        const turnId = agent.activeTurnId(sessionId);
        if (!turnId) throw new AttestError(ErrorCode.CONFLICT, '该会话当前没有可插入的回合');
        return agent.steer(sessionId, {
          turnId, messageId: this.ids.next('msg'), text,
          ...(images === undefined ? {} : { images }), ...(files === undefined ? {} : { files }),
        });
      }),
      preview: (sessionId, options) => this.guard(sessionId, () => {
        const { label, paths } = restoreOptions(options, sessionId, false);
        return paths === undefined
          ? agent.previewRollback(sessionId, label as string | undefined)
          : agent.previewFiles(sessionId, label as string, paths as readonly string[]);
      }),
      restore: (sessionId, options) => this.guard(sessionId, () => {
        const { label, previewId, paths } = restoreOptions(options, sessionId, true);
        return paths === undefined
          ? agent.rollback(sessionId, label as string, previewId as string)
          : agent.restoreFiles(sessionId, label as string, { paths: paths as readonly string[], previewId: previewId as string });
      }),
    });
  }

  /** 校验目标编号与关停状态，底层异常统一转为带会话编号的任务诊断。 */
  private async guard<T>(sessionId: string, run: () => T | Promise<T>): Promise<T> {
    if (typeof sessionId !== 'string' || !sessionId.trim()) {
      throw new TaskError(new AttestError(ErrorCode.INVALID_ARGUMENT, '需要明确的会话编号'), sessionId);
    }
    try {
      this.shutdown.assertOpen();
      return await run();
    } catch (cause) {
      if (cause instanceof TaskError) throw cause;
      throw new TaskError(cause, sessionId);
    }
  }
}

/** 附件只接受普通对象里的 images、files，且都必须是数组；非法形状在派发前拒绝。 */
const attachments = (options: AttestSessionAttachments | undefined, sessionId: string): AttestSessionAttachments => {
  if (options !== undefined && (!Shape.isObject(options) || Object.keys(options).some(key => !(attachmentKeys as readonly string[]).includes(key)))) {
    throw new TaskError(new AttestError(ErrorCode.INVALID_ARGUMENT, '附件选项只接受 images 与 files'), sessionId);
  }
  const { images, files } = options ?? {};
  if ((images !== undefined && !Array.isArray(images)) || (files !== undefined && !Array.isArray(files))) {
    throw new TaskError(new AttestError(ErrorCode.INVALID_ARGUMENT, 'images 与 files 必须是数组'), sessionId);
  }
  return options ?? {};
};

/** 恢复参数：label 与 paths 的规则随阶段不同，previewId 在确认阶段必填。 */
const restoreOptions = (
  options: { readonly label?: unknown; readonly previewId?: unknown; readonly paths?: unknown } | undefined,
  sessionId: string,
  confirm: boolean,
): { readonly label?: unknown; readonly previewId?: unknown; readonly paths?: unknown } => {
  if (options !== undefined && (!Shape.isObject(options) || Object.keys(options).some(key => !(restoreKeys as readonly string[]).includes(key)))) {
    throw new TaskError(new AttestError(ErrorCode.INVALID_ARGUMENT, '恢复选项只接受 label、previewId、paths'), sessionId);
  }
  const { label, previewId, paths } = options ?? {};
  if (label !== undefined && !nonBlank(label)) throw new TaskError(new AttestError(ErrorCode.INVALID_ARGUMENT, 'label 必须是非空字符串'), sessionId);
  if (paths !== undefined && (!Array.isArray(paths) || paths.some(path => !nonBlank(path)))) {
    throw new TaskError(new AttestError(ErrorCode.INVALID_ARGUMENT, 'paths 必须是非空路径数组'), sessionId);
  }
  if (paths !== undefined && !nonBlank(label)) throw new TaskError(new AttestError(ErrorCode.INVALID_ARGUMENT, '恢复所选文件需要指定 checkpoint 标签'), sessionId);
  if (confirm && !nonBlank(label)) throw new TaskError(new AttestError(ErrorCode.INVALID_ARGUMENT, '确认恢复需要指定 checkpoint 标签'), sessionId);
  if (confirm && !nonBlank(previewId)) throw new TaskError(new AttestError(ErrorCode.INVALID_ARGUMENT, '确认恢复需要预览返回的 previewId'), sessionId);
  return { label, previewId, paths };
};
