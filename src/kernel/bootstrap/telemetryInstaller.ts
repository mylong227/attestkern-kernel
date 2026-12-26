import { join } from 'node:path';
import type { RuntimeTelemetryPort } from '../../contracts/ports/runtime/runtimeTelemetry/runtimeTelemetryPort.ts';
import type { AttestKernelInput } from './attestKernelTypes/attestKernelInput.ts';
import type { JsonlRuntimeTelemetry } from '../governance/telemetry/jsonlRuntimeTelemetry.ts';

/** 负责启动时的遥测选择。显式关闭优先于配置中的端口。 */
export class TelemetryInstaller {
  public constructor(
    private readonly create: (options: ConstructorParameters<typeof JsonlRuntimeTelemetry>[0]) => RuntimeTelemetryPort,
    private readonly warn: (kind: string) => void,
  ) {}

  public resolve(
    input: AttestKernelInput['telemetry'],
    workspaceRoot: string,
    configured: RuntimeTelemetryPort | undefined,
  ): RuntimeTelemetryPort | undefined {
    if (input === false) return undefined;
    if (input === undefined) return configured;
    if (this.isTelemetryPort(input)) return input;
    const defaults = { dir: join(workspaceRoot, '.attestkern', 'telemetry') };
    if (input === true) return this.create(defaults);
    if (typeof input !== 'object' || input === null) {
      this.warn(typeof input);
      return configured;
    }
    return this.create({
      ...(input.dir === undefined && input.path === undefined ? defaults : {}),
      ...(input.dir === undefined ? {} : { dir: input.dir }),
      ...(input.path === undefined ? {} : { path: input.path }),
    });
  }

  private isTelemetryPort(value: unknown): value is RuntimeTelemetryPort {
    if (typeof value !== 'object' || value === null) return false;
    const candidate = value as Partial<RuntimeTelemetryPort>;
    return (
      typeof candidate.record === 'function' &&
      typeof candidate.read === 'function' &&
      typeof candidate.verify === 'function'
    );
  }
}
