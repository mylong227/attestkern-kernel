import type { ShellPolicyMode } from "./shellPolicyMode.ts";

/** 策略选项。 */
export interface ShellCommandPolicyOptions {
  /** 模式：默认取环境变量 `ATTESTKERN_SHELL_POLICY`（`enforce` 为强制，其余一律 audit）。 */
  readonly mode?: ShellPolicyMode;
  /** 命令替换（`$(` / 反引号）是否按违规处理，默认 **true**（把数据变成命令的经典注入构造）。 */
  readonly denySubstitution?: boolean;
  /** 拒绝执行的程序名列表（大小写不敏感，忽略路径与 Windows 扩展名）。 */
  readonly denyPrograms?: readonly string[];
  /** 程序白名单：一旦给出，不在名单内的程序即违规。默认不启用。 */
  readonly allowPrograms?: readonly string[];
}
