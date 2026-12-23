import { AttestError, ErrorCode } from './attestError.ts';

/** 必需审计观察失败须越过普通遥测的异常隔离，原始错误保留在 cause。 */
export class RequiredObserverError extends AttestError {
  public constructor(stage: 'observe' | 'flush', cause: unknown) {
    super(ErrorCode.VERIFICATION_FAILED, `必需审计观察失败 (${stage})`, { cause });
  }
}
