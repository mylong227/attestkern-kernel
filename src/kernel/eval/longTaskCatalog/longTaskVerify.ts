import { VerifyCommandRunner } from "../../util/api/verifyCommand.ts";
import type { LongTaskSpec } from "../longTaskCatalog/longTaskSpec.ts";
import type { LongTaskVerifyResult } from "../longTaskCatalog/longTaskVerifyResult.ts";
import { VERIFY_OUTPUT_BYTES } from "./longTaskCatalogValues.ts";
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';

const verifier = new VerifyCommandRunner();

export class LongTaskVerify {
  /**
   * 在隔离仓库里跑一次验证命令。
   * @param spec 任务定义（用其 verifyCommand / timeoutMs）。
   * @param cwd 隔离仓库根。
   * @returns 验证结果（含命令文本，便于报告复核）。
   */
  public static async run(
    spec: Pick<LongTaskSpec, 'verifyCommand' | 'timeoutMs'>,
    cwd: string,
    verifierPath?: string | undefined,
  ): Promise<LongTaskVerifyResult> {
    if (verifierPath !== undefined && spec.verifyCommand.trim() !== 'node verify.mjs') {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, '独立评分文件需要任务声明 node verify.mjs');
    }
    const outcome = await verifier.run(
      verifierPath === undefined ? spec.verifyCommand : process.execPath,
      cwd,
      spec.timeoutMs,
      VERIFY_OUTPUT_BYTES,
      verifierPath === undefined ? undefined : [verifierPath],
    );
    return { ...outcome, command: spec.verifyCommand };
  }
}
