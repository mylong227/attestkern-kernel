import { readFileSync } from 'node:fs';
import { ErrorMessage } from '../../foundation/errorMessage.ts';
import { BundleDecoder } from './bundleDecoder.ts';
import type { BundleReadResult } from './bundleCodec/bundleReadResult.ts';

/** 读取一次包字节。文件错误和解码错误分别保留原有原因。 */
export class BundleReader {
  public constructor(private readonly readBytes: (path: string) => Buffer) {}

  public readFiles(path: string): BundleReadResult {
    let raw: Buffer;
    try {
      raw = this.readBytes(path);
    } catch (err) {
      return {
        ok: false,
        reason: `无法读取包文件：${String(ErrorMessage.of(err))}`,
      };
    }
    return BundleDecoder.decode(raw);
  }

  public readManifestJson(path: string): ReturnType<typeof BundleDecoder.manifest> {
    const read = this.readFiles(path);
    return read.ok ? BundleDecoder.manifest(read.files) : read;
  }
}

export const bundleReader = new BundleReader(readFileSync);
