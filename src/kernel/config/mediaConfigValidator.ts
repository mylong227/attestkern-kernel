import { z } from 'zod';
import type { FileConfig } from '../../contracts/ports/config/fileConfig.ts';
import { ConfigSectionGuard } from './configSectionGuard.ts';

const numeric = z.number({ error: '应为有限数' }).optional();
const pathError = '应为非空字符串路径';
const binaryPath = z.string({ error: pathError }).regex(/\S/u, pathError).optional();
const entryError = '含非法条目（须为非空字符串）';

// 类型、枚举和未知键错误在启动时拒绝。有限数的舍入、上下限及环境优先级由 MediaConfigResolver 统一处理。
export const mediaSchema = z.strictObject({
  ffmpegPath: binaryPath,
  ffprobePath: binaryPath,
  maxFrames: numeric,
  maxDimension: numeric,
  maxFrameBytes: numeric,
  maxTotalBytes: numeric,
  maxInputBytes: numeric,
  timeoutMs: numeric,
  sceneThreshold: numeric,
  jpegQuality: numeric,
  videoFormat: z.enum(['jpeg', 'png'], { error: '只能是 jpeg / png' }).optional(),
  extraSearchPaths: z.array(z.string({ error: entryError }).regex(/\S/u, entryError), {
    error: '应为字符串数组（追加的二进制搜索目录）',
  }).readonly().optional(),
}, { error: '应为对象' }).readonly();

export class MediaConfigValidator {
  public validate(cfg: FileConfig): string | undefined {
    return ConfigSectionGuard.validateSchema('media', mediaSchema, cfg.media);
  }
}

export const mediaConfigValidator = new MediaConfigValidator();
