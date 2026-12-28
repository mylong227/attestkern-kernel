import type { RuntimeTelemetryPort } from '../../contracts/ports/runtime/runtimeTelemetry/runtimeTelemetryPort.ts';
import { ConfigError } from '../../contracts/errors/configError.ts';
import { Shape } from '../../foundation/shape/shape.ts';

/** 遥测是宿主管理的服务，校验所需方法，不复制、冻结或调用端口。 */
export class RuntimeTelemetryGuard {
  public isPort(value: unknown): value is RuntimeTelemetryPort {
    return Shape.isObject(value) &&
      typeof value.record === 'function' &&
      typeof value.read === 'function' &&
      typeof value.verify === 'function' &&
      (value.name === undefined || typeof value.name === 'string');
  }

  public validate(value: unknown): void {
    if (value !== undefined && !this.isPort(value)) {
      throw new ConfigError('config.runtimeTelemetry 必须提供 record、read、verify 方法');
    }
  }
}

export const runtimeTelemetryGuard = new RuntimeTelemetryGuard();
