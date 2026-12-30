import { resolve } from 'node:path';
import type { SandboxPort } from '../../../contracts/ports/runtime/sandbox/sandboxPort.ts';

/** 晚绑定命令包装：按调用期根解析实际沙箱实例（子代理/隔离工作流）。 */
export class SandboxCommandWrapper {
  /** 已按根缓存的沙箱子实例上限（超过即用一次性实例，避免无界增长）。 */
  private static readonly MAX_SCOPED_ROOTS = 16;

  /** 根 → 沙箱子实例（同一根的多次命令复用同一实例）。 */
  private readonly scoped = new Map<string, SandboxPort>();

  /** 待释放的包装结果 → 产出它的沙箱实例（命令结束即释放临时工件）。 */
  private readonly pending = new Map<
    string,
    { readonly sandbox: SandboxPort; readonly command: string; readonly cwd: string }
  >();

  /**
   * @param base 装配期沙箱（绑定配置工作区根）。
   * @param configuredRoot 装配期工作区根（与 `base` 同根；ctx 根等于它时直接用 base）。
   */
  public constructor(
    private readonly base: SandboxPort,
    private readonly configuredRoot: string,
  ) {}

  /**
   * 按**本次调用**的根解析包装器：ctx 根 != 装配根时先 `rescope(根)`。
   *
   * 为什么不能装配期绑死（2026-12-12 CR R4/p09-1）：子代理的 shell 端口是同一个实例，
   * 但它的 `context.workspaceRoot` 是隔离工作树；绑死父根沙箱会让子代写操作按父根裁决，
   * 隔离承诺与事实不符。
   * @param command 原始命令文本。
   * @param cwd 本次调用的工作目录（= ctx 根；由工具从 `context.workspaceRoot` 取得）。
   * @returns 包装后的命令文本。
   * @throws 底层 `wrapCommand` 的 fail-closed 错误（根越界、平台不支持、工具缺失）。
   */
  public wrap(command: string, cwd: string): string {
    const sandbox = this.scopeFor(cwd);
    if (sandbox.wrapCommand === undefined) {
      return command;
    }
    const wrapped = sandbox.wrapCommand(command, cwd);
    this.pending.set(wrapped, { sandbox, command, cwd });
    return wrapped;
  }

  /**
   * 命令结束释放临时工件（幂等；未跟踪的包装结果 no-op）。
   * @param wrapped `wrap` 返回的命令文本。
   * @returns 无返回值。
   */
  public release(wrapped: string): void {
    const entry = this.pending.get(wrapped);
    if (entry === undefined) {
      return;
    }
    this.pending.delete(wrapped);
    entry.sandbox.releaseWrappedCommand?.(entry.command, entry.cwd);
  }

  /**
   * 解析本次调用应使用的沙箱实例。
   * @param cwd 本次调用的工作目录。
   * @returns 装配期实例（根相同）或按根重建的实例。
   */
  private scopeFor(cwd: string): SandboxPort {
    const target = resolve(cwd);
    if (target === resolve(this.configuredRoot) || this.base.rescope === undefined) {
      return this.base;
    }
    // 受约束的子根由执行守卫按委派生命周期持有，不能缓存已释放的后端。
    if (this.base.assertDispatch) return this.base.rescope(target);
    const cached = this.scoped.get(target);
    if (cached !== undefined) {
      return cached;
    }
    const scoped = this.base.rescope(target);
    if (this.scoped.size >= SandboxCommandWrapper.MAX_SCOPED_ROOTS) {
      return scoped;
    }
    this.scoped.set(target, scoped);
    return scoped;
  }
}
