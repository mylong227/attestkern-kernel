/**
 * 阶段3步骤3.4-c1：在途请求表实现归位 foundation（纯簿记/定时器，零 env/业务实现）。
 * 本文件保留薄 facade 维持既有内部导入路径稳定，声明周期内逐步退役（阶段5）；
 * 实现见 src/foundation/concurrency/pendingRequests.ts，identity 由 foundationPureAlgorithms 测试守。
 */
export { PendingRequests } from '../../../foundation/concurrency/pendingRequests.ts';
export type { PendingHandlers, PendingTimeout } from '../../../foundation/concurrency/pendingRequests.ts';
