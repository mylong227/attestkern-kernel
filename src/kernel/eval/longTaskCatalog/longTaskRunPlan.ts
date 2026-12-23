import { resolve } from "node:path";
import { ENV } from '../../../contracts/ports/config/envName.ts';
import { adapterEnvironment } from '../../config/api/adapterEnvironment.ts';
import type { LongTaskCliOptions } from "./longTaskCliOptions.ts";
import type { LongTaskSpec } from "./longTaskSpec.ts";
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';

/**
 * CLI 参数解析与 skip 判定（入口脚本只做 I/O，语义在这里可测）。
 */
export class LongTaskRunPlan {
  /**
   * 解析 `--key value` / `--key=value` 形式的参数（未知旗标 fail-closed）。
   * @param argv 参数数组（不含 node/脚本）。
   * @param defaults 缺省任务目录。
   * @returns 规范化选项。
   */
  public static parseArgs(
    argv: readonly string[],
    defaults: { readonly tasksDir: string },
  ): LongTaskCliOptions {
    let k = 1;
    let dryRun = false;
    let selfCheck = false;
    let longHorizon = false;
    let model: string | undefined;
    let tasksDir = defaults.tasksDir;
    let out: string | undefined;
    let transcriptsDir: string | undefined;
    let only: readonly string[] | undefined;
    let timeoutScale = 1;
    for (let i = 0; i < argv.length; i += 1) {
      const token = argv[i] ?? '';
      const [flag, inline] = LongTaskRunPlan.splitFlag(token);
      const value = (): string => {
        if (inline !== undefined) return inline;
        const next = argv[i + 1];
        if (next === undefined) throw new AttestError(ErrorCode.INVALID_ARGUMENT, `${String(flag)} 需要取值`);
        i += 1;
        return next;
      };
      if (flag === '--dry-run') dryRun = true;
      else if (flag === '--self-check') selfCheck = true;
      else if (flag === '--long-horizon') longHorizon = true;
      else if (flag === '--k') k = Number(value());
      else if (flag === '--model') model = value();
      else if (flag === '--tasks') tasksDir = value();
      else if (flag === '--out') out = value();
      else if (flag === '--transcripts') transcriptsDir = value();
      else if (flag === '--timeout-scale') timeoutScale = Number(value());
      else if (flag === '--only')
        only = value()
          .split(',')
          .map((part) => part.trim());
      else throw new AttestError(ErrorCode.INVALID_ARGUMENT, `未知参数：${String(token)}`);
    }
    if (!Number.isInteger(k) || k < 1) throw new AttestError(ErrorCode.INVALID_ARGUMENT, `--k 必须是正整数`);
    if (!Number.isFinite(timeoutScale) || timeoutScale <= 0 || timeoutScale > 10) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, `--timeout-scale 必须是 (0, 10] 内的数`);
    }
    if (only !== undefined && (only.length === 0 || only.some((id) => id === ''))) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, `--only 必须是非空 id 列表`);
    }
    return {
      k,
      dryRun,
      selfCheck,
      longHorizon,
      model,
      tasksDir: resolve(tasksDir),
      out,
      transcriptsDir,
      only,
      timeoutScale,
    };
  }

  /**
   * 无凭据时的显式 skip 理由（**不 mock 冒充真实跑分**）。
   * @param env 进程环境（缺省 `process.env`）。
   * @returns skip 理由；有 key 时 undefined。
   */
  public static skipReason(env: NodeJS.ProcessEnv = adapterEnvironment.current()): string | undefined {
    const key = env[ENV.apiKey];
    if (typeof key === 'string' && key.trim() !== '') return undefined;
    return `ATTESTKERN_API_KEY 未设置（显式 skipped，不用 mock 冒充真实长任务跑分）`;
  }

  /**
   * `--dry-run` 报告（只含任务 id 与配置，不调模型；不回显凭据）。
   * @param options CLI 选项。
   * @param specs 生效任务。
   * @returns 可 JSON 序列化的计划。
   */
  public static dryRunReport(
    options: LongTaskCliOptions,
    specs: readonly LongTaskSpec[],
  ): Record<string, unknown> {
    return {
      dryRun: true,
      k: options.k,
      model: options.model ?? null,
      longHorizon: options.longHorizon,
      timeoutScale: options.timeoutScale,
      tasksDir: options.tasksDir,
      tasks: specs.map((spec) => ({
        id: spec.id,
        repo: spec.repo,
        verifyCommand: spec.verifyCommand,
        expectedFiles: [...spec.expectedFiles],
        timeoutMs: spec.timeoutMs,
        maxTokens: spec.maxTokens,
      })),
    };
  }

  /**
   * 拆 `--flag=value`（无等号时第二项为 undefined）。
   * @param token 原始 token。
   * @returns 旗标与内联值。
   */
  private static splitFlag(token: string): readonly [string, string | undefined] {
    const index = token.indexOf('=');
    if (index <= 0) return [token, undefined];
    return [token.slice(0, index), token.slice(index + 1)];
  }
}
