import type { AcpSessionOptions } from "./acpSessionOptions.ts";
import type { AcpSessionRuntime } from "./acpSessionRuntime.ts";

/** 会话运行时工厂（CLI 装配真实 Agent，测试注入替身）。 */
export type AcpSessionFactory = (options: AcpSessionOptions) => Promise<AcpSessionRuntime>;
