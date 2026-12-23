import type { RuntimeStartupPolicy } from '../../contracts/ports/runtime/runtimeStartupPolicy.ts';
import type { RuntimeModulePorts } from '../../contracts/ports/composition/runtimeModulePorts.ts';
import type { z } from 'zod';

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
  private readonly ports: ReadonlySet<ServiceKeyLike<unknown>>;
  private readonly slices: ReadonlySet<ConfigSlice<z.ZodType>>;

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
    if (knownPorts.length !== new Set(knownPorts.map(port => port.name)).size) {
      throw new AttestError(ErrorCode.ALREADY_EXISTS, '端口令牌重复注册');
    }
    if (knownSlices.length !== new Set(knownSlices.map(slice => slice.id)).size) {
      throw new AttestError(ErrorCode.ALREADY_EXISTS, '配置切片重复注册');
    }
    this.ports = new Set(knownPorts);
    this.slices = new Set(knownSlices);
  }

  /**
   * 校验清单；任一违规 fail-closed（带机读码的 AttestError，不静默跳过）。
   * @throws AttestError 重复/缺失/环/错误 token/未知配置键。
   */
  public validate(): void {
    this.installOrder();
  }

  /** 有环、重复或缺失的依赖不能产生可用的安装顺序。 */
  public installOrder(): ReadonlyArray<string> {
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
    startup?: RuntimeStartupPolicy,
  ) {
    const order = this.installOrder();
    const ids = new Set(Array.from(this.slices, slice => slice.id));
    for (const id of Object.keys(config)) {
      if (!ids.has(id)) throw new AttestError(ErrorCode.CONFIG_ERROR, `未知配置切片: ${id}`);
    }
    let active: ModuleContribution | undefined;
    const port = <T>(token: ServiceKeyLike<T>): T => {
      if (!this.ports.has(token)) throw new AttestError(ErrorCode.NOT_CONFIGURED, `未知端口令牌: ${token.name}`);
      if (active && !active.requiredPorts.includes(token) && !active.optionalPorts.includes(token)) {
        throw new AttestError(ErrorCode.NOT_CONFIGURED, `模块 ${active.id} 未声明端口: ${token.name}`);
      }
      return portOf(token);
    };
    for (const module of this.manifest) {
      for (const token of module.requiredPorts) {
        if (port(token) == null) {
          throw new AttestError(ErrorCode.NOT_CONFIGURED, `模块 ${module.id} 必需端口未绑定: ${token.name}`);
        }
      }
    }
    const ports: Partial<RuntimeModulePorts> = {};
    const context: ModuleContext & { readonly ports: Partial<RuntimeModulePorts> } = Object.freeze({
      config: Object.isFrozen(config) ? config : Object.freeze({ ...config }),
      port,
      get ports() {
        if (active) throw new AttestError(ErrorCode.NOT_CONFIGURED, '安装期间不能读取未完成的端口集合');
        return ports;
      },
    });
    const byId = new Map(this.manifest.map(module => [module.id, module]));
    for (const id of order) {
      active = byId.get(id);
      const contribution = active?.installer?.(context, startup);
      active = undefined;
      if (contribution === undefined) continue;
      for (const key of Object.keys(contribution)) {
        if (Object.hasOwn(ports, key)) {
          throw new AttestError(ErrorCode.ALREADY_EXISTS, `模块 ${id} 重复提供端口: ${key}`);
        }
      }
      Object.assign(ports, contribution);
    }
    Object.freeze(ports);
    return context;
  }

  /** 校验单模块配置切片：id 唯一且属于已知切片（未知配置键 fail-closed）。 */
  private validateSlices(module: ModuleContribution, seen: Set<string>): void {
    for (const slice of module.configSlices) {
      if (seen.has(slice.id)) {
        throw new AttestError(ErrorCode.ALREADY_EXISTS, `配置切片重复归属: ${slice.id}`);
      }
      if (!this.slices.has(slice)) {
        throw new AttestError(ErrorCode.CONFIG_ERROR, `模块 ${module.id} 引用未知配置切片: ${slice.id}`);
      }
      seen.add(slice.id);
    }
  }

  /** 校验单模块端口：模块内不重复、required/optional 不重叠、token 已注册（错误 token fail-closed）。 */
  private validatePorts(module: ModuleContribution): void {
    const declared = [...module.requiredPorts, ...module.optionalPorts];
    if (declared.length !== new Set(declared.map(port => port.name)).size) {
      throw new AttestError(ErrorCode.ALREADY_EXISTS, `模块 ${module.id} 端口声明重复`);
    }
    for (const token of declared) {
      if (!this.ports.has(token)) {
        throw new AttestError(ErrorCode.NOT_CONFIGURED, `模块 ${module.id} 端口令牌未注册: ${token.name}`);
      }
    }
  }

  /** 校验依赖：每条 requires 指向已登记模块（缺失依赖 fail-closed）。 */
  private validateDependencies(ids: ReadonlySet<string>): void {
    for (const module of this.manifest) {
      const dependencies = [...module.requires, ...(module.optionalRequires ?? [])];
      if (new Set(dependencies).size !== dependencies.length) {
        throw new AttestError(ErrorCode.ALREADY_EXISTS, `模块 ${module.id} 依赖重复`);
      }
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
      for (const dep of [...module.requires, ...(module.optionalRequires ?? []).filter(id => indegree.has(id))]) {
        if (!indegree.has(dep)) return undefined;
        indegree.set(module.id, (indegree.get(module.id) ?? 0) + 1);
        outgoing.get(dep)?.push(module.id);
      }
    }
    let ready = ids.filter(id => indegree.get(id) === 0);
    const order: string[] = [];
    const rank = new Map(ids.map((id, index) => [id, index]));
    while (ready.length > 0) {
      const layer: string[] = [];
      for (const id of ready) {
        order.push(id);
        for (const next of outgoing.get(id) ?? []) {
          const remaining = indegree.get(next)! - 1;
          indegree.set(next, remaining);
          if (remaining === 0) layer.push(next);
        }
      }
      ready = layer.sort((a, b) => rank.get(a)! - rank.get(b)!);
    }
    return order.length === ids.length ? order : undefined;
  }
}
