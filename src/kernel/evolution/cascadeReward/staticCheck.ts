import type { CodeCandidate } from "../rlvrLoop.ts";

/** 静态预检项：纯函数、零成本。返回 `undefined` = 通过；返回规则名 = 短路否决。 */
export type StaticCheck = (candidate: CodeCandidate) => string | undefined;
