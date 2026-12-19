import { z } from 'zod';

import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import type { ModuleContext } from '../../contracts/ports/composition/moduleContext.ts';
import type { ServiceKeyLike } from '../../contracts/ports/runtime/serviceKeyLike.ts';
import type { ConfigSlice } from '../config/slices/configSlice.ts';
import type { ModuleContribution } from './moduleContribution.ts';

/**
 * 模块清单组合器（阶段 3 步骤 3.1）：启动期校验静态清单并按依赖拓扑序安装。
 *
 * 一个内聚概念——「把已登记清单变成可安装的、fail-closed 的顺序」：
 * - 校验重复模块 id / 缺失依赖 / 依赖环 / 模块内重复端口 / 未知端口令牌 / 未知配置切片；
 * - 拓扑排序产出安装顺序（Kahn，同层按清单声明序，确定性可回放）；
 * - install 按拓扑序调用各模块 installer，产出冻结的 typed ModuleContext。
 *
 * 实例服务（校验/编排有状态：持有构造注入的已知端口/切片集合），多 Runtime 隔离；
 * 不读 env、不 import 具体 adapter/receipts/context 实现（AGENTS.md §2/§3、ADR-001）。
 */
export class ModuleComposer {
  private readonly portNames: ReadonlySet<string>;
  private readonly sliceIds: ReadonlySet<string>;

  /**
   * @param manifest 静态清单（代码内 frozen 数据，不扫描目录）。
   * @param knownPorts 组合根已知端口令牌全集（校验 token 是否注册）。
   * @param knownSlices 组合根已知配置切片全集（校验未知配置键）。
   */
  public constructor(
    private readonly manifest: ReadonlyArray<ModuleContribution>,
    knownPorts: ReadonlyArray<ServiceKeyLike<unknown>>,
    knownSlices: ReadonlyArray<ConfigSlice<z.ZodType>>,
  ) {
    this.portNames = new Set(knownPorts.map((port) => port.name));
    this.sliceIds = new Set(knownSlices.map((slice) => slice.id));
  }

  /**
   * 校验清单；任一违规 fail-closed（带机读码的 AttestError，不静默跳过）。
   * @throws AttestError 重复/缺失/环/错误 token/未知配置键。
   */
  public validate(): void {
    const ids = new Set<string>();
    const sliceOwners = new Set<string>();
    for (const module of this.manifest) {
      if (ids.has(module.id)) {
        throw new AttestError(ErrorCode.ALREADY_EXISTS, `模块 id 重复: ${module.id}`);
      }
      ids.add(module.id);
      this.validateSlices(module, sliceOwners);
      this.validatePorts(module);
    }
    this.validateDependencies(ids);
    if (ModuleComposer.topoOrder(this.manifest) === undefined) {
      throw new AttestError(ErrorCode.CONFIG_ERROR, '模块依赖存在环');
    }
  }

  /**
   * 依赖拓扑序（Kahn）——先依赖、后消费者；同层保持清单声明序。
   * @throws AttestError 清单非法（validate 未通过或存在环）。
   * @returns 模块 id 安装顺序。
   */
  public installOrder(): ReadonlyArray<string> {
    const order = ModuleComposer.topoOrder(this.manifest);
    if (order === undefined) {
      throw new AttestError(ErrorCode.CONFIG_ERROR, '模块依赖存在环或缺失依赖');
    }
    return order;
  }

  /**
   * 按拓扑序安装模块贡献并产出冻结上下文。
   * @param config 启动期冻结配置快照（按 slice id 分组）。
   * @param portOf 按强类型令牌取端口的实现（组合根提供）。
   * @returns 冻结的 ModuleContext（installer 按序消费同一上下文）。
   */
  public install(
    config: Readonly<Record<string, unknown>>,
    portOf: <T>(token: ServiceKeyLike<T>) => T,
  ): ModuleContext {
    this.validate();
    const context: ModuleContext = Object.freeze({ config, port: portOf });
    const byId = new Map(this.manifest.map((module) => [module.id, module]));
    for (const id of this.installOrder()) {
      byId.get(id)?.installer?.(context);
    }
    return context;
  }

  /** 校验单模块配置切片：id 唯一且属于已知切片（未知配置键 fail-closed）。 */
  private validateSlices(module: ModuleContribution, seen: Set<string>): void {
    for (const slice of module.configSlices) {
      if (seen.has(slice.id)) {
        throw new AttestError(ErrorCode.ALREADY_EXISTS, `配置切片重复归属: ${slice.id}`);
      }
      if (!this.sliceIds.has(slice.id)) {
        throw new AttestError(ErrorCode.CONFIG_ERROR, `模块 ${module.id} 引用未知配置切片: ${slice.id}`);
      }
      seen.add(slice.id);
    }
  }

  /** 校验单模块端口：模块内不重复、required/optional 不重叠、token 已注册（错误 token fail-closed）。 */
  private validatePorts(module: ModuleContribution): void {
    const requiredNames = module.requiredPorts.map((port) => port.name);
    const optionalNames = module.optionalPorts.map((port) => port.name);
    // 先按原始长度查重（Set 会抹掉重复，不能先去重再比）。
    const allNames = [...requiredNames, ...optionalNames];
    if (allNames.length !== new Set(allNames).size) {
      throw new AttestError(ErrorCode.ALREADY_EXISTS, `模块 ${module.id} 端口声明重复`);
    }
    const required = new Set(requiredNames);
    const optional = new Set(optionalNames);
    for (const name of required) {
      if (!this.portNames.has(name)) {
        throw new AttestError(ErrorCode.NOT_CONFIGURED, `模块 ${module.id} 必需端口未注册: ${name}`);
      }
    }
    for (const name of optional) {
      if (!this.portNames.has(name)) {
        throw new AttestError(ErrorCode.NOT_CONFIGURED, `模块 ${module.id} 可选端口令牌未注册: ${name}`);
      }
    }
  }

  /** 校验依赖：每条 requires 指向已登记模块（缺失依赖 fail-closed）。 */
  private validateDependencies(ids: ReadonlySet<string>): void {
    for (const module of this.manifest) {
      for (const dep of module.requires) {
        if (!ids.has(dep)) {
          throw new AttestError(ErrorCode.NOT_CONFIGURED, `模块 ${module.id} 依赖未知模块: ${dep}`);
        }
      }
    }
  }

  /**
   * 纯计算拓扑排序（Kahn）；返回 undefined 表示环或缺失依赖。
   * 私有静态：无状态、确定性，符合纯静态函数允许条件（AGENTS.md §2）。
   */
  private static topoOrder(manifest: ReadonlyArray<ModuleContribution>): string[] | undefined {
    const ids = manifest.map((module) => module.id);
    const indegree = new Map<string, number>();
    const outgoing = new Map<string, string[]>();
    for (const id of ids) {
      indegree.set(id, 0);
      outgoing.set(id, []);
    }
    for (const module of manifest) {
      for (const dep of module.requires) {
        if (!indegree.has(dep)) return undefined;
        indegree.set(module.id, (indegree.get(module.id) ?? 0) + 1);
        outgoing.get(dep)?.push(module.id);
      }
    }
    const ready = ids.filter((id) => indegree.get(id) === 0);
    const order: string[] = [];
    for (let index = 0; index < ready.length; index += 1) {
      const id = ready[index] as string;
      order.push(id);
      for (const next of outgoing.get(id) ?? []) {
        const remaining = (indegree.get(next) ?? 0) - 1;
        indegree.set(next, remaining);
        if (remaining === 0) ready.push(next);
      }
    }
    return order.length === ids.length ? order : undefined;
  }
}
