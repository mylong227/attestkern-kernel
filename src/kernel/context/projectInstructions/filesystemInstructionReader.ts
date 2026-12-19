import { readFile, stat } from 'node:fs/promises';
import { AttestError, ErrorCode } from '../../../contracts/errors/attestError.ts';
import type { InstructionReader } from './instructionReader.ts';

/**
 * 真实文件读取器（常驻指令的 fs 适配实现）。
 *
 * 读前 `stat` 判体积，超过 `maxBytes` 直接抛错（fail-closed）——避免一个异常大的
 * `AGENTS.md` 先整份进内存。`maxBytes = 0` 表示不做读前判体积（对齐旧 `defaultReader`
 * 无界分支；总预算仍在合并阶段生效）。
 */
export class FilesystemInstructionReader {
  public constructor(private readonly maxBytes: number) {}

  /** 读路径的 `InstructionReader` 实现；由组合根构造后注入 loader。 */
  public readonly read: InstructionReader = async (path: string): Promise<string> => {
    if (this.maxBytes > 0) {
      const info = await stat(path);
      if (info.size > this.maxBytes) {
        throw new AttestError(
          ErrorCode.LIMIT_EXCEEDED,
          `常驻指令文件超过读取上限：${String(path)}（${String(info.size)} > ${String(this.maxBytes)} 字节）`,
        );
      }
    }
    return await readFile(path, 'utf8');
  };
}
