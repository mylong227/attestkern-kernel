import { realpathSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { PathBoundary } from './pathBoundary.ts';
import { AttestError, ErrorCode } from '../../../contracts/errors/attestError.ts';
import type { MinimumIsolation } from '../../../contracts/ports/config/minimumIsolation.ts';
import { ISOLATION_AXES } from '../../../contracts/ports/runtime/sandbox/isolationAxis.ts';
import type { SandboxAction, SandboxDecision, SandboxPort } from '../../../contracts/ports/runtime/sandbox/sandboxPort.ts';

/** 在真实包装入口重新读取当前证据。审批与原沙箱的判断仍分别生效。 */
export class IsolationGuard implements SandboxPort {
  public readonly name: string;
  public readonly wrapArgv?: NonNullable<SandboxPort['wrapArgv']>;
  private readonly policy: MinimumIsolation;
  private readonly boundIdentity: string | undefined;
  private readonly children = new Map<string, IsolationGuard>();
  private released = false;

  public constructor(
    private readonly inner: SandboxPort,
    policy: MinimumIsolation,
    private readonly binding: { readonly root: string; readonly now: () => number; readonly platform: NodeJS.Platform },
  ) {
    this.name = inner.name;
    this.boundIdentity = this.rootIdentity();
    this.policy = { ...policy, required: policy.trust === 'trusted' ? [...policy.required] : [...ISOLATION_AXES] };
    const wrap = inner.wrapArgv?.bind(inner);
    if (wrap) {
      this.wrapArgv = (argv, cwd) => {
        this.assertDispatch(cwd);
        const wrapped = wrap(argv, cwd);
        this.assertDispatch(cwd);
        return wrapped;
      };
    }
  }

  /** 只暴露可核对的状态，不返回命令、路径、令牌或原始后端异常。 */
  public inspect() {
    const { policyVersion, required, trust } = this.policy;
    const evidence = this.evidence();
    const missing = required.filter(axis => evidence?.axes?.[axis] !== 'proven');
    return { policyVersion, required: [...required], trust, missing,
      satisfied: evidence !== undefined && missing.length === 0 };
  }

  /** 只输出经过根身份、后端、平台、时效和策略版本核验的四轴事实。 */
  public facts() {
    const proof = this.evidence();
    const axes = ISOLATION_AXES.map(axis => {
      const state = proof?.axes?.[axis];
      return { axis, state: state === 'proven' || state === 'absent' ? state : 'unknown' } as const;
    });
    return {
      axes, required: [...this.policy.required], policyVersion: this.policy.policyVersion,
      ...(proof && { backend: proof.backend, platform: proof.platform, expiresAtMs: proof.expiresAtMs }),
    };
  }

  /** 在委派存活期内把工具包装器、命令门禁和宿主观察绑定到同一子根。 */
  public openChild(root: string) {
    const key = resolve(root);
    if (this.children.has(key) || key === resolve(this.binding.root) || this.released) {
      throw new AttestError(ErrorCode.CONFLICT, '隔离工作区已被占用或释放');
    }
    const child = this.rescope(key);
    this.children.set(key, child);
    return { child, release: () => {
      if (this.children.get(key) !== child) return;
      child.released = true;
      this.children.delete(key);
    } };
  }

  public async check(action: SandboxAction): Promise<SandboxDecision> {
    if (action.kind === 'command' && !action.toolInvocation && !this.inspect().satisfied) {
      return { allowed: false, category: 'os', reason: '当前命令的隔离证据不足或已失效' };
    }
    return this.inner.check(action);
  }

  public wrapCommand(command: string, cwd: string): string {
    this.assertDispatch(cwd);
    if (!this.inner.wrapCommand) throw new AttestError(ErrorCode.PERMISSION_DENIED, '缺少隔离命令包装器');
    const wrapped = this.inner.wrapCommand(command, cwd);
    try {
      this.assertDispatch(cwd);
      return wrapped;
    } catch (error) {
      this.inner.releaseWrappedCommand?.(command, cwd);
      throw error;
    }
  }

  public releaseWrappedCommand(command: string, cwd: string): void {
    this.inner.releaseWrappedCommand?.(command, cwd);
  }

  public rescope(root: string): IsolationGuard {
    if (this.released) throw new AttestError(ErrorCode.PERMISSION_DENIED, '隔离工作区已释放');
    if (resolve(root) === resolve(this.binding.root)) return this;
    const child = this.children.get(resolve(root));
    if (child) return child;
    const scoped = this.inner.rescope?.(root);
    if (!scoped) throw new AttestError(ErrorCode.PERMISSION_DENIED, '当前沙箱无法绑定新的执行根');
    return new IsolationGuard(scoped, this.policy, { ...this.binding, root });
  }

  public assertDispatch(cwd: string): void {
    if (!this.inspect().satisfied || !this.containsDirectory(cwd)) {
      throw new AttestError(ErrorCode.PERMISSION_DENIED, '执行根或隔离能力与授权不匹配');
    }
  }

  /** 同名目录可能已被替换，或父目录中的符号链接已改指向。无法观测身份时拒绝执行。 */
  private rootIdentity(): string | undefined {
    try {
      const physical = realpathSync.native(this.binding.root);
      const stat = statSync(physical, { bigint: true });
      if (!stat.isDirectory() || stat.ino === 0n) return undefined;
      return JSON.stringify([physical, String(stat.dev), String(stat.ino), String(stat.birthtimeNs)]);
    } catch {
      return undefined;
    }
  }

  private containsDirectory(cwd: string): boolean {
    if (resolve(cwd) === resolve(this.binding.root)) return true;
    try {
      return statSync(cwd).isDirectory() && PathBoundary.contains(this.binding.root, cwd) &&
        PathBoundary.contains(this.binding.root, realpathSync.native(cwd));
    } catch {
      return false;
    }
  }

  private evidence() {
    if (this.released) return undefined;
    try {
      const proof = this.inner.isolationEvidence?.();
      if (!proof || !this.inner.wrapCommand || !proof.workspaceRoot
        || resolve(proof.workspaceRoot) !== resolve(this.binding.root)
        || proof.platform !== this.binding.platform || proof.backend !== this.name
        || this.inner.name !== this.name || proof.policyVersion !== this.policy.policyVersion
        || !Number.isSafeInteger(proof.expiresAtMs) || proof.expiresAtMs <= this.binding.now()
        || !this.boundIdentity || this.rootIdentity() !== this.boundIdentity) return undefined;
      return proof;
    } catch {
      return undefined;
    }
  }
}
