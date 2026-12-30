import { createHash } from 'node:crypto';
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import type { OrganizationPolicyReference } from '../../../contracts/ports/security/authzen/organizationPolicyReference.ts';
import { AttestError, ErrorCode } from '../../../contracts/errors/attestError.ts';
import { Jcs } from '../../../foundation/jcs.ts';

/** 宿主控制的发布登记目录。只写不可变摘要，不以工作区的文件充当信任来源。 */
export class OrganizationPolicyRegistry {
  public bind(directory: string, reference: OrganizationPolicyReference): void {
    const invalid = new AttestError(ErrorCode.CONFIG_ERROR, 'authZenPolicy 发布登记不可用或同一版本内容冲突');
    try {
      if (!isAbsolute(directory)) throw invalid;
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      if (!lstatSync(directory).isDirectory()) throw invalid;
      const key = createHash('sha256').update(Jcs.serialize([reference.id, reference.version])).digest('hex');
      const path = join(directory, key + '.pin');
      const digest = createHash('sha256').update(Jcs.serialize(reference)).digest();
      let file: number;
      try {
        file = openSync(path, 'wx', 0o600);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || !this.matches(path, digest)) throw invalid;
        return;
      }
      try {
        writeFileSync(file, digest);
        fsyncSync(file);
      } finally {
        closeSync(file);
      }
    } catch {
      throw invalid;
    }
  }

  private matches(path: string, digest: Buffer): boolean {
    if (!lstatSync(path).isFile()) return false;
    const file = openSync(path, 'r');
    try {
      const stored = Buffer.alloc(digest.length + 1);
      return readSync(file, stored) === digest.length && stored.subarray(0, digest.length).equals(digest);
    } finally {
      closeSync(file);
    }
  }
}
