import { join } from 'node:path';
import { ConfigError } from '../../contracts/errors/configError.ts';
import { runtimeTelemetryGuard } from '../config/runtimeTelemetryGuard.ts';
import type { RuntimeTelemetryPort } from '../../contracts/ports/runtime/runtimeTelemetry/runtimeTelemetryPort.ts';
import type { AttestKernelInput } from './attestKernelTypes/attestKernelInput.ts';
import type { JsonlRuntimeTelemetry } from '../governance/telemetry/jsonlRuntimeTelemetry.ts';

/** 负责启动时的遥测选择。显式关闭优先于配置中的端口。 */
export class TelemetryInstaller {
  public constructor(
    private readonly create: (options: ConstructorParameters<typeof JsonlRuntimeTelemetry>[0]) => RuntimeTelemetryPort,
    private readonly warn: (kind: string) => void,
  ) {}

  /** 首次 await 前确定端口和路径，实际文件创建仍在回执初始化后。 */
  public prepare(
    input: AttestKernelInput['telemetry'],
    workspaceRoot: string,
    configured: RuntimeTelemetryPort | undefined,
  ): () => RuntimeTelemetryPort | undefined {
    if (input === false) return () => undefined;
    if (input === undefined) return () => configured;
    if (runtimeTelemetryGuard.isPort(input)) return () => input;
    if (input !== true && (typeof input !== 'object' || input === null)) {
      this.warn(typeof input);
      return () => configured;
    }
    const options = input === true ? {} : input;
    const { dir, path } = options;
    if (
      ![Object.prototype, null].includes(Object.getPrototypeOf(options)) ||
      Reflect.ownKeys(options).some(key => key !== 'dir' && key !== 'path') ||
      [dir, path].some(value => value !== undefined && (typeof value !== 'string' || !value.trim()))
    ) {
      throw new ConfigError('telemetry 必须是完整遥测端口或有效的 dir、path 选项');
    }
    const target = dir === undefined && path === undefined
      ? { dir: join(workspaceRoot, '.attestkern', 'telemetry') }
      : { ...(dir === undefined ? {} : { dir }), ...(path === undefined ? {} : { path }) };
    return () => this.create(target);
  }
}
