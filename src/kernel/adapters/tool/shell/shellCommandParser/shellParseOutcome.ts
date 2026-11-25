import type { ShellCommandPlan } from "./shellCommandPlan.ts";

/** 解析成败（判别联合，失败必带原因，便于 fail-closed 拒绝与审计留痕）。 */
export type ShellParseOutcome =
  | { readonly ok: true; readonly plan: ShellCommandPlan }
  | { readonly ok: false; readonly reason: string };
