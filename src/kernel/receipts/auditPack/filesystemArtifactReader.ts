/**
 * 文件系统工件读取器（组合根默认实现）。
 *
 * 把 `existsSync` 与 `JsonlLines.forEach` 收口到此处，使 `AuditPackVerifier` 保持零
 * `node:fs` 依赖；行为与原 `AuditPacks.verifyFile` 内联调用逐字节一致。
 */
import { existsSync } from 'node:fs';
import type { ArtifactReader } from '../../../contracts/ports/receipts/artifactReader.ts';
import { JsonlLines } from '../../util/api/lines.ts';

/** 真实 fs 工件读取器。 */
export class FilesystemArtifactReader implements ArtifactReader {
  private readonly lines = new JsonlLines();
  /** @inheritdoc */
  public exists(path: string): boolean {
    return existsSync(path);
  }

  /** @inheritdoc */
  public forEachLine(path: string, onLine: (line: string) => void): void {
    this.lines.forEach(path, onLine);
  }
}
