/**
 * Wave2 / media：`ViewMediaTool.readHead` 的收尾容错。
 *
 * 判据口径：只替换 `node:fs/promises.open` 为「读成功但 close 抛错」的句柄——验证
 * close 失败**不会**把已经读到的文件头毁掉（收尾路径不得反噬结果）。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test, vi } from 'vitest';

const closeError = new Error('close failed');

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    open: async (): Promise<unknown> => ({
      read: async (buffer: Buffer): Promise<{ readonly bytesRead: number }> => {
        buffer.write('GIF89a', 0, 'ascii');
        return { bytesRead: 6 };
      },
      close: async (): Promise<void> => {
        throw closeError;
      },
    }),
  };
});

const { ViewMediaTool } = await import(
  '../../../../src/kernel/adapters/tool/media/viewMediaTool.ts'
);
const { MediaConfigResolver } = await import('../../../../src/kernel/config/mediaConfigResolver.ts');

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('readHead：句柄 close 抛错被吞掉，嗅探结果仍交付', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-cov-e-viewmedia-close-'));
  tempDirs.push(root);
  const { writeFileSync } = await import('node:fs');
  writeFileSync(join(root, 'a.gif'), Buffer.from('GIF89a'));
  const tool = new ViewMediaTool({
    workspaceRoot: root,
    extractor: {
      name: 'stub',
      supports: () => true,
      extract: async (request: { readonly probe: unknown }) => ({
        frames: [
          {
            index: 0,
            timestampMs: 0,
            width: 1,
            height: 1,
            durationMs: undefined,
            mediaType: 'image/png',
            bytes: Buffer.from('x'),
          },
        ],
        probe: request.probe as never,
        notes: [],
        truncated: false,
      }),
    },
    options: MediaConfigResolver.resolve(undefined, {}),
  });
  const result = await tool.handle(
    { id: 'c1', name: 'view_media', arguments: { path: 'a.gif' } },
    { sessionId: 's', workspaceRoot: root },
  );
  assert.equal(result.ok, true);
  assert.match(result.output ?? '', /已抽帧读取 a\.gif/u);
});
