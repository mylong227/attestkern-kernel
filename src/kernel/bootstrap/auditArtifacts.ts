import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { AttestKernelSupport } from './attestKernelSupport.ts';

/** 审计归档和回执导出共享的时间来源、目录命名与私有文件落盘规则。 */
export class AuditArtifacts {
  public readonly now: () => Date;
  private readonly files: { readonly mkdir: typeof mkdir; readonly writeFile: typeof writeFile };

  public constructor(now: () => Date = () => new Date(), files: AuditArtifacts['files'] = { mkdir, writeFile }) {
    this.now = now;
    this.files = files;
  }

  public async directory(
    workspaceRoot: string,
    issuerId: string,
    options: { readonly directory: string | undefined; readonly suffix: string },
  ): Promise<string> {
    const target = options.directory === undefined
      ? join(workspaceRoot, '.attestkern', 'audit-bundles',
          `${AttestKernelSupport.safeFilePart(issuerId)}-${AttestKernelSupport.stamp(this.now())}${options.suffix}`)
      : resolve(options.directory);
    await this.files.mkdir(target, { recursive: true });
    return target;
  }

  public async write(path: string, data: string | Uint8Array): Promise<void> {
    await this.files.writeFile(path, data, { mode: 0o600 });
  }

  public async json(path: string, data: unknown): Promise<void> {
    await this.write(path, `${JSON.stringify(data, null, 2)}\n`);
  }
}
