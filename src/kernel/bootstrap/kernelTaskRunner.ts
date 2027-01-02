import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import type { AgentResult } from '../../contracts/ports/runtime/agent/agentResult.ts';
import type { TaskInput } from '../../contracts/ports/runtime/agent/taskInput.ts';
import type { ModelCapabilityAxis } from '../../contracts/ports/model/capability/modelCapabilityAxis.ts';
import type { ModelCapabilityRow } from '../../contracts/ports/model/capability/modelCapabilityRow.ts';
import type { AttestRuntime } from '../../contracts/ports/composition/attestRuntime.ts';
import { Shape } from '../../foundation/shape/shape.ts';
import { hostIds } from '../util/id.ts';
import { RunManifestBuilder } from '../core/runManifestBuilder.ts';
import { ModelCapabilityExplainer } from '../adapters/model/api/capability.ts';
import type { AttestKernelParts } from './attestKernelTypes/attestKernelParts.ts';
import type { AttestTaskResult } from './attestKernelTypes/attestTaskResult.ts';
import { TaskError } from './taskError.ts';
import { TaskHistory } from './taskHistory.ts';
import type { TaskResult } from './taskResult.ts';
import type { AttestKernelTasks } from './attestKernelTasks.ts';
import type { KernelCertificates } from './kernelCertificates.ts';
import type { KernelShutdown } from './kernelShutdown.ts';
import { KernelSessionTasks } from './kernelSessionTasks.ts';

/** 统一新旧调用的任务准入与完成处理。 */
export class KernelTaskRunner {
  public constructor(
    private readonly shutdown: Pick<KernelShutdown, 'assertOpen'>,
    private readonly activeChecks: ReadonlyMap<string, AbortController>,
    private readonly certificates: Pick<KernelCertificates, 'issueCertificate'>,
  ) {}

  public async execute(sessionId: string | undefined, run: () => Promise<AgentResult>): Promise<AgentResult> {
    this.shutdown.assertOpen();
    if (sessionId !== undefined && this.activeChecks.has(sessionId)) throw new AttestError(ErrorCode.SESSION_BUSY, '会话正在验证');
    return this.certificates.issueCertificate(await run());
  }

  /** 仅把绑定后的操作交给应用，内部实例不作为属性或原型暴露。 */
  public bind(host: Pick<AttestKernelTasks, 'capabilities' | 'close'> & Pick<AttestKernelParts, 'agent' | 'runtime' | 'storage' | 'config' | 'modelCapabilities'> & {
    cancel(reason: 'user' | 'timeout' | 'shutdown' | undefined, sessionId: string): void;
  }, results: TaskResult): AttestKernelTasks {
    const resume = async (id: string, input: string | { readonly afterSeq: number; readonly limit?: number },
      options?: Omit<TaskInput, 'prompt'>) => {
      if (typeof input === 'string') {
        return this.perform(id, () => {
          const task = this.input(input, options);
          this.requireModel(host, task);
          return host.agent.resume(id, task);
        }, results);
      }
      this.target(id);
      try {
        this.shutdown.assertOpen();
        if (options !== undefined) throw new AttestError(ErrorCode.INVALID_ARGUMENT, '重连不能附带执行参数');
        const cursor = TaskHistory.cursor(input);
        const history = await host.storage.load(id);
        const evaluator = host.config.authZenEvaluator;
        RunManifestBuilder.assertOrganization(history, evaluator?.organization);
        evaluator?.assertCurrent?.();
        return TaskHistory.page(id, history, cursor);
      } catch (cause) {
        throw new TaskError(cause, id);
      }
    };
    let closing: Promise<void> | undefined;
    return Object.freeze<AttestKernelTasks>({
      runTask: async (prompt, options) => {
        const id = options?.sessionId === undefined ? (host.runtime.host?.ids ?? hostIds).next('sess') : options.sessionId;
        return this.perform(id, () => {
          const task = this.input(prompt, options);
          this.requireModel(host, task);
          return host.agent.runTask(task, undefined, undefined, id);
        }, results);
      },
      resume: resume as AttestKernelTasks['resume'],
      resumeSuspended: (id, commands) => this.perform(id, () => {
        if (!Array.isArray(commands) || !commands.length || commands.some(command => !Shape.isObject(command))) {
          throw new AttestError(ErrorCode.RESUME_INVALID, '需提供当前挂起请求的决策');
        }
        return host.agent.resumeSuspended(id, commands);
      }, results),
      session: new KernelSessionTasks(this.shutdown, host.agent, host.runtime.host?.ids ?? hostIds, results,
        (id, run) => this.execute(id, run)).bind(),
      cancel: (id, options) => {
        this.target(id);
        try {
          this.shutdown.assertOpen();
          if (options !== undefined && (!Shape.isObject(options) ||
            (options.reason !== undefined && !['user', 'timeout', 'shutdown'].includes(options.reason)))) {
            throw new AttestError(ErrorCode.INVALID_ARGUMENT, '无效的取消原因');
          }
          host.cancel(options?.reason, id);
        } catch (cause) {
          throw new TaskError(cause, id);
        }
      },
      capabilities: () => {
        try {
          this.shutdown.assertOpen();
          return structuredClone(host.capabilities());
        } catch (cause) {
          throw new TaskError(cause);
        }
      },
      close: options => {
        if (closing) return closing;
        if (options !== undefined && !Shape.isObject(options)) {
          return Promise.reject(new TaskError(new AttestError(ErrorCode.INVALID_ARGUMENT, '无效的关闭参数')));
        }
        closing = host.close(options).catch((cause: unknown) => {
          if (cause instanceof AttestError && cause.code === ErrorCode.INVALID_ARGUMENT) closing = undefined;
          throw new TaskError(cause);
        });
        return closing;
      },
    });
  }

  private target(id: string): void {
    if (typeof id !== 'string' || !id.trim()) {
      throw new TaskError(new AttestError(ErrorCode.INVALID_ARGUMENT, '需要明确的会话编号'));
    }
  }

  private input(prompt: string, options?: Omit<TaskInput, 'prompt'>): TaskInput {
    if (typeof prompt !== 'string' || (options !== undefined && !Shape.isObject(options))) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, '需要任务文本和有效的选项');
    }
    const { images, files, signal } = options ?? {};
    return { prompt, images, files, signal };
  }

  /**
   * 任务级能力检查（EX-01 步骤 4）：按任务输入推导必需能力，对照已配置模型的矩阵行。
   * 所有候选都已知不支持时在入场处拒绝（没有回合、没有请求、没有副作用），并说明模型、缺哪项、修复方式。
   * 宿主直接注入 ModelPort 时没有可识别的模型版本，交给派发前门禁。
   */
  private requireModel(
    host: { readonly modelCapabilities?: readonly ModelCapabilityRow[] | undefined; readonly runtime: Pick<AttestRuntime, 'tools'> },
    task: TaskInput,
  ): void {
    const rows = host.modelCapabilities ?? [];
    if (rows.length === 0) return;
    const required: ModelCapabilityAxis[] = [];
    if (host.runtime.tools.list().length > 0) required.push('tools');
    if (task.images?.length) required.push('images');
    if (task.files?.length) required.push('files');
    const gap = ModelCapabilityExplainer.gapAcross(rows, required);
    if (gap !== undefined) throw new AttestError(ErrorCode.NOT_SUPPORTED, `已配置的模型都无法承担该任务：${gap}`);
  }

  private async perform(id: string, run: () => Promise<AgentResult>, results: TaskResult): Promise<AttestTaskResult> {
    this.target(id);
    try {
      const result = await this.execute(id, run);
      return await results.project(result);
    } catch (cause) {
      if (cause instanceof TaskError && cause.partial?.sessionId === id) return results.project(cause.partial, cause);
      throw new TaskError(cause, id);
    }
  }
}
