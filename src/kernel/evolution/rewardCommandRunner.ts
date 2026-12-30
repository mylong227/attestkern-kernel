import { unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Candidate } from '../../contracts/ports/runtime/evolution.ts';
import { PolicySandbox } from '../security/api/sandbox.ts';
import { AsyncChildProcess } from '../util/api/process.ts';
import type { RewardVerdict } from './rewardCoverageMeter.ts';
import type { CodeCandidate } from './rlvrLoop.ts';
import type { VerifiableRewardFn } from "./verifiableReward/verifiableRewardFn.ts";
import type { VerifiableCodeRewardOptions } from "./verifiableReward/verifiableCodeRewardOptions.ts";

/** 统一执行奖励命令，临时代码只存活到本次沙箱裁决和执行结束。 */
export class RewardCommandRunner {
  public constructor(
    private readonly processes: AsyncChildProcess,
    private readonly sandboxFor: (cwd?: string) => NonNullable<VerifiableCodeRewardOptions['sandbox']>,
    private readonly files: {
      readonly pathFor: (extension: string) => string;
      readonly write: (path: string, code: string) => void;
      readonly remove: (path: string) => void;
    },
  ) {}

  public fromCommand(
    commandFor: (candidate: Candidate) => string | undefined,
    cwdFor?: (candidate: Candidate) => string | undefined,
  ): VerifiableRewardFn {
    return async (candidate) => {
      const cmd = commandFor(candidate);
      if (cmd === undefined) return 0;
      try {
        return await this.succeeds(cmd, cwdFor?.(candidate)) ? 1 : 0;
      } catch {
        return 0;
      }
    };
  }

  public forCode(
    commandFor: (candidate: CodeCandidate) => string | undefined,
    opts: VerifiableCodeRewardOptions = {},
  ): (candidate: CodeCandidate) => Promise<RewardVerdict> {
    const token = opts.codeFileToken ?? '%CODE_FILE%';
    const extension = opts.codeFileExtension ?? '.ts';
    return async (candidate) => {
      const cmd = commandFor(candidate);
      if (cmd === undefined) {
        return { reward: 0, verifiable: false, reason: 'unverifiable:no-command' };
      }
      const tmp = cmd.includes(token) ? this.files.pathFor(extension) : undefined;
      try {
        if (tmp !== undefined) {
          try {
            this.files.write(tmp, candidate.code);
          } catch (error) {
            return { reward: 0, verifiable: false, reason: `unverifiable:write-error:${String(error)}` };
          }
        }
        // 临时目录可能含空格，shell 命令中的文件路径需要引号。
        const command = tmp === undefined ? cmd : cmd.split(token).join(`"${tmp}"`);
        if (opts.executeVerification) {
          const verified = await opts.executeVerification(command);
          if (verified === undefined) return { reward: 0, verifiable: false, reason: 'unverifiable:unconfirmed' };
          return { reward: verified ? 1 : 0, verifiable: true, reason: verified ? 'verified-pass' : 'verified-fail' };
        }
        return await this.verify(command, opts.cwdFor?.(candidate), opts.sandbox);
      } finally {
        if (tmp !== undefined) {
          try {
            this.files.remove(tmp);
          } catch {
            // 写入失败时文件可能不存在，清理失败也不能覆盖原始判据。
          }
        }
      }
    };
  }

  private async verify(
    command: string,
    cwd: string | undefined,
    sandbox: VerifiableCodeRewardOptions['sandbox'],
  ): Promise<RewardVerdict> {
    const decision = await (sandbox ?? this.sandboxFor(cwd)).check({ kind: 'command', target: command });
    if (!decision.allowed) {
      return {
        reward: 0,
        verifiable: false,
        reason: `unverifiable:sandbox-denied:${decision.reason ?? 'sandbox denied'}`,
      };
    }
    try {
      return await this.succeeds(command, cwd)
        ? { reward: 1, verifiable: true, reason: 'verified-pass' }
        : { reward: 0, verifiable: true, reason: 'verified-fail' };
    } catch (error) {
      return { reward: 0, verifiable: false, reason: `unverifiable:spawn-error:${String(error)}` };
    }
  }

  private async succeeds(command: string, cwd: string | undefined): Promise<boolean> {
    const result = await this.processes.spawnSyncAsync(command, [], { cwd, encoding: 'utf8', shell: true, timeout: 120_000 });
    return result.status === 0;
  }
}

export const rewardCommandRunner = new RewardCommandRunner(
  new AsyncChildProcess(),
  (cwd) => new PolicySandbox({ workspaceRoot: cwd ?? process.cwd() }),
  {
    pathFor: (extension) => join(
      tmpdir(),
      `attestkern-rlvr-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}${extension}`,
    ),
    write: (path, code) => writeFileSync(path, code, 'utf8'),
    remove: unlinkSync,
  },
);
