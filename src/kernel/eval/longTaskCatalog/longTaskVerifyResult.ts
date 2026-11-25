import { type VerifyCommandOutcome } from "../../util/verifyCommandRunner.ts";

/** 验证执行结果（在通用命令结果上补充命令文本）。 */
export interface LongTaskVerifyResult extends VerifyCommandOutcome {
  /** 实际执行的命令。 */
  readonly command: string;
}
