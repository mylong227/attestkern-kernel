import type { RewardVerdict } from "../../../contracts/ports/runtime/evolution/rewardVerdict.ts";

/**
 * 命令探针：把「命令退出码」奖励改造成**带判据明细**的版本（不改变原奖励语义）。
 * - 命令缺失 → { reward: 0, verifiable: false, reason: 'unverifiable:no-command' }；
 * - spawn 抛错/超时崩溃 → { reward: 0, verifiable: false, reason: 'unverifiable:spawn-error' }；
 * - 命令真实跑完 → { reward: 0|1, verifiable: true, reason: 'verified-pass' | 'verified-fail' }。
 */
export class CommandRewardProbe {
  /** 候选 → 待验证命令抽取器。 */
  private readonly commandFor: (candidate: unknown) => string | undefined;
  /** 候选 → 工作目录抽取器（可选）。 */
  private readonly cwdFor: ((candidate: unknown) => string | undefined) | undefined;
  /** 命令执行注入点（返回退出码；测试注入桩保证确定性）。 */
  private readonly spawn: (cmd: string, cwd: string | undefined) => { status: number | null };

  /**
   * @param commandFor 从候选抽取待验证命令
   * @param cwdFor 从候选抽取工作目录（可选）
   * @param spawn 执行注入点（默认 sync 退出码 -1；测试注入桩保证确定性）
   */
  public constructor(
    commandFor: (candidate: unknown) => string | undefined,
    cwdFor?: (candidate: unknown) => string | undefined,
    spawn: (cmd: string, cwd: string | undefined) => { status: number | null } = () => ({
      status: -1,
    }),
  ) {
    this.commandFor = commandFor;
    this.cwdFor = cwdFor;
    this.spawn = spawn;
  }

  /**
   * 验证单个候选并给出判据明细。
   * @param candidate 候选（透传给 commandFor/cwdFor）
   * @returns 判据明细（reward + verifiable + reason）
   */
  public async verify(candidate: unknown): Promise<RewardVerdict> {
    const cmd = this.commandFor(candidate);
    if (cmd === undefined)
      return { reward: 0, verifiable: false, reason: 'unverifiable:no-command' };
    try {
      const r = this.spawn(cmd, this.cwdFor?.(candidate));
      const status = r.status ?? -1;
      return status === 0
        ? { reward: 1, verifiable: true, reason: 'verified-pass' }
        : { reward: 0, verifiable: true, reason: 'verified-fail' };
    } catch (err) {
      return { reward: 0, verifiable: false, reason: `unverifiable:spawn-error:${String(err)}` };
    }
  }
}
