import { createHash } from 'node:crypto';

/** 测试宿主根据本次实际写入值构造凭据，不从失败现场回读。 */
export class WorkflowWrites {
  public static effect(path: string, before: string | Buffer | null, after: string | Buffer | null) {
    const digest = (bytes: string | Buffer | null): string | null =>
      bytes === null ? null : createHash('sha256').update(bytes).digest('hex');
    return { path, before: digest(before), after: digest(after) };
  }
}
