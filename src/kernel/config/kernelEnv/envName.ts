import type { ENV } from '../kernelEnv.ts';

/** 登记名（`ENV` 的值）——`KernelEnv.raw` 只接受它，拼错即编译错。 */
export type EnvName = (typeof ENV)[keyof typeof ENV];
