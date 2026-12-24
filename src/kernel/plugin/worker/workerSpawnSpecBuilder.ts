import { dirname } from 'node:path';
import { ENV } from '../../../contracts/ports/config/envName.ts';
import { adapterEnvironment } from '../../config/api/adapterEnvironment.ts';
import { PluginWorkerLimits } from './pluginWorkerLimits.ts';
import type { WorkerSpawnSpec } from "./workerSpawnSpecBuilder/workerSpawnSpec.ts";
export type { WorkerSpawnSpec } from "./workerSpawnSpecBuilder/workerSpawnSpec.ts";
export type { WorkerSpawnSpecOptions } from "./workerSpawnSpecBuilder/workerSpawnSpecOptions.ts";

import type { WorkerSpawnSpecOptions } from "./workerSpawnSpecBuilder/workerSpawnSpecOptions.ts";

/**
 * 构造 Worker 的 spawn 参数（ADR-0012）。
 *
 * 单独成类的原因：沙箱 argv 包装、Node 权限参数、最小环境三件事叠加后会让
 * `spawnWorker` 超过函数体上限。实例只保存权限开关，子进程环境仍按白名单投影。
 */
export class WorkerSpawnSpecBuilder {
  private readonly permission = adapterEnvironment.raw(ENV.pluginWorkerPermission) !== '0';

  /**
   * 构造参数。
   * @param options 构造选项。
   * @returns bin/args/env/verbatim。
   */
  public build(options: WorkerSpawnSpecOptions): WorkerSpawnSpec {
    const permissionArgs = this.permission
      ? [
          '--permission',
          `--allow-fs-read=${dirname(options.entryPath)}`,
          `--allow-fs-read=${options.workerEntry}`,
        ]
      : [];
    const args = [...permissionArgs, options.workerEntry, '--plugin-worker'];
    const parent = adapterEnvironment.current();
    const env: NodeJS.ProcessEnv = {
      [ENV.pluginWorkerSession]: options.session,
      [ENV.pluginEntry]: options.entryPath,
      [ENV.pluginName]: options.pluginName,
      [ENV.pluginWorkerMaxFrameBytes]: String(PluginWorkerLimits.MAX_FRAME_BYTES),
      SYSTEMROOT: parent['SystemRoot'] ?? '',
      TEMP: parent['TEMP'] ?? '',
      TMP: parent['TMP'] ?? '',
      PATH: parent['PATH'] ?? '',
    };
    const wrapped = this.wrap(options, args, parent);
    return { ...wrapped, env, verbatim: wrapped.verbatim };
  }

  /**
   * 应用沙箱包装（优先无 shell 的 wrapArgv）。
   * @param options 构造选项。
   * @param args 原始 Worker argv。
   * @param parent 本次子进程的环境来源。
   * @returns bin/args/verbatim。
   */
  private wrap(
    options: WorkerSpawnSpecOptions,
    args: readonly string[],
    parent: Readonly<NodeJS.ProcessEnv>,
  ): { bin: string; args: string[]; verbatim: boolean } {
    const sandbox = options.sandbox;
    if (sandbox?.wrapArgv !== undefined) {
      const wrapped = sandbox.wrapArgv([process.execPath, ...args], dirname(options.entryPath));
      return { bin: wrapped.bin, args: wrapped.args, verbatim: false };
    }
    if (sandbox?.wrapCommand !== undefined) {
      // 2026-11-11 审计 P1：POSIX 侧必须用**单引号**——双引号内 `$(...)` / 反引号 /
      // `$VAR` 照常被内层 sh 展开，不可信 entry 可借 `entry: "$(curl …|sh).js"` 把
      // Worker 的能力隔离整体绕开（node --permission 只授给 node 进程，sh 子进程无界）。
      // 单引号 + `'\''` 转义可中和全部插值；Win32 cmd 分支保留双引号（%VAR% 风险由
      // Loader 的 entry 白名单在源头拦截，双引号负责空格）。
      const quote =
        process.platform === 'win32'
          ? (value: string): string => `"${value.replace(/"/gu, '""')}"`
          : (value: string): string => `'${value.replace(/'/gu, `'\\''`)}'`;
      const inner = [process.execPath, ...args].map(quote).join(' ');
      const command = sandbox.wrapCommand(inner, dirname(options.entryPath));
      if (process.platform === 'win32') {
        return {
          bin: parent['ComSpec'] ?? 'cmd.exe',
          args: ['/d', '/s', '/c', command],
          verbatim: true,
        };
      }
      return { bin: '/bin/sh', args: ['-c', command], verbatim: false };
    }
    return { bin: process.execPath, args: [...args], verbatim: false };
  }
}
