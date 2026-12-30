import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import { ISOLATION_AXES } from '../../contracts/ports/runtime/sandbox/isolationAxis.ts';
import type { SandboxPort } from '../../contracts/ports/runtime/sandbox/sandboxPort.ts';
import { IsolationGuard } from '../security/api/sandbox.ts';
import { SubagentToolScope } from './subagentToolScope.ts';
import { ToolSubset } from './toolSubset.ts';
import type { SubagentExecutionPorts } from '../../contracts/ports/subagent/subagentExecutionPorts.ts';

/** 只有新根的执行端口可以为委派提供命令能力。无法重建时只保留父端口允许的读取。 */
export class DelegatedSandbox {
  public readonly sandbox: SandboxPort;
  public readonly unbound: boolean;
  public readonly release: () => void;

  public constructor(parent: SandboxPort, root: string) {
    try {
      const lease = parent instanceof IsolationGuard ? parent.openChild(root) : undefined;
      const scoped = lease?.child ?? parent.rescope?.(root);
      if (scoped) {
        this.sandbox = scoped;
        this.release = lease?.release ?? (() => undefined);
        this.unbound = false;
        return;
      }
    } catch {
      // 无法换根不影响只读分析，禁止调用父根命令包装器。
    }
    this.release = () => undefined;
    this.unbound = true;
    this.sandbox = {
      name: 'unbound',
      check: async action => action.kind === 'file_read' || action.toolInvocation
        ? parent.check(action) : { allowed: false, category: 'os', reason: '子工作区无法绑定沙箱' },
      assertDispatch: () => { throw new AttestError(ErrorCode.PERMISSION_DENIED, '子工作区无法绑定沙箱'); },
    };
  }

  public facts(phase: 'allocated' | 'finished') {
    const facts = this.sandbox instanceof IsolationGuard ? this.sandbox.facts()
      : { axes: ISOLATION_AXES.map(axis => ({ axis, state: 'unknown' as const })) };
    return { phase, ...facts };
  }

  public ports(parent: SubagentExecutionPorts, root: string): SubagentExecutionPorts {
    const tools = this.unbound ? new ToolSubset(parent.tools,
      new Set(parent.tools.list().map(item => item.name).filter(name => SubagentToolScope.allowedRead(name, 'unbound')))) : parent.tools;
    return { ...parent, workspaceRoot: root, sandbox: this.sandbox, elevatedSandbox: this.sandbox, native: undefined, tools };
  }
}
