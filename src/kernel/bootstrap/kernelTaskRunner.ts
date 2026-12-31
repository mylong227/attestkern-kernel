import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import type { AgentResult } from '../../contracts/ports/runtime/agent/agentResult.ts';
import type { Agent } from '../composition/agent.ts';
import type { AttestKernelTasks } from './attestKernelTasks.ts';
import type { KernelCertificates } from './kernelCertificates.ts';
import type { KernelShutdown } from './kernelShutdown.ts';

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
  public bind(host: Pick<AttestKernelTasks, 'resumeSuspended' | 'capabilities' | 'close'> & {
    readonly agent: Pick<Agent, 'runTask' | 'resume'>;
    cancel(reason: 'user' | 'timeout' | 'shutdown' | undefined, sessionId: string): void;
  }): AttestKernelTasks {
    const target = (id: string): string => {
      if (typeof id !== 'string' || !id.trim()) throw new AttestError(ErrorCode.INVALID_ARGUMENT, '需要明确的会话编号');
      return id;
    };
    return Object.freeze<AttestKernelTasks>({
      runTask: async (prompt, { sessionId, images, files, signal } = {}) => {
        const id = sessionId === undefined ? undefined : target(sessionId);
        return this.execute(id, () => host.agent.runTask({ prompt, images, files, signal }, undefined, undefined, id));
      },
      resume: async (id, prompt, { images, files, signal } = {}) =>
        this.execute(target(id), () => host.agent.resume(id, { prompt, images, files, signal })),
      resumeSuspended: async (id, commands) => {
        if (!Array.isArray(commands) || !commands.length) {
          throw new AttestError(ErrorCode.RESUME_INVALID, '需提供当前挂起请求的决策');
        }
        return host.resumeSuspended(target(id), commands);
      },
      cancel: (id, options) => host.cancel(options?.reason, target(id)),
      capabilities: () => structuredClone(host.capabilities()),
      close: options => host.close(options),
    });
  }
}
