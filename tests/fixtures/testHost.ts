/**
 * 测试用宿主能力门面（阶段3步骤3.4-c3-f）。
 *
 * 直接 new 协议类（不经组合根）的测试夹具统一注入本实例：它委托真实 kernel 实现，
 * 但测试代码位于 kernel 边界之外，import kernel/composition 合法（边界规则只约束 src/）。
 * 需要隔离特定能力时用 vi.spyOn(host.log, 'warn') 等，不改静态状态。
 */
import { DefaultHostFacade } from '../../src/kernel/composition/defaultHostFacade.ts';

/** 共享测试宿主能力门面（无状态委托，多测试复用安全）。 */
export const testHost = new DefaultHostFacade();
