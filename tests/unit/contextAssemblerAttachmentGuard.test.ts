/**
 * 附件水合的路径遏制（2026-12-12 CR5 P1 / R4-p14-2）。
 *
 * 判据：绝对 path 与相对 path 一样以 sessions 根为上界；工作区内 junction/symlink 指向区外
 * 同样拒绝；区内绝对路径照常水合。附件读不出来只降级为「保留信封」，不让整条历史失败。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test } from 'vitest';

import { ContextAssembler } from '../../src/kernel/context/contextAssembler.ts';
import type { FileAttachment } from '../../src/contracts/ports/model/model.ts';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';

const roots: string[] = [];
const makeRoot = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-attach-guard-'));
  roots.push(root);
  return root;
};

const eventOf = (files: readonly FileAttachment[]): SessionEvent => ({
  id: 'e1',
  type: 'user',
  sessionId: 's',
  timestamp: '2026-12-12T00:00:00.000Z',
  payload: { content: 'x', files },
});

const filesAfterBuild = (root: string | undefined, files: readonly FileAttachment[]): readonly FileAttachment[] =>
  new ContextAssembler([], root).build([eventOf(files)])[0]?.files ?? [];

/** 目录链接：Windows 用 junction（无需管理员），POSIX 用 dir symlink。 */
const linkDir = (target: string, link: string): void => {
  symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
};

/** 删除链接本身（recursive 只对 junction 需要，且不会跟进目标目录）。 */
const removeLink = (link: string): void => {
  rmSync(link, { recursive: true, force: true });
};

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

test('绝对 path 指向 sessions 根之外：拒绝水合（不把任意文件读进模型上下文）', () => {
  const root = makeRoot();
  const outside = makeRoot();
  const secret = join(outside, 'id_rsa');
  writeFileSync(secret, 'TOP-SECRET', 'utf8');

  const files = filesAfterBuild(root, [{ name: 'leak', mediaType: 'text/plain', path: secret }]);
  assert.deepEqual(files, [], '区外绝对路径必须被省略');
});

test('工作区内的目录不能作为文件附件读入', () => {
  const root = makeRoot();
  const path = join(root, 'directory');
  mkdirSync(path);
  const files = filesAfterBuild(root, [{ name: 'dir', mediaType: 'text/plain', path }]);
  assert.equal(files[0]?.data, undefined);
  assert.equal(files[0]?.path, path);
});

test('绝对 path 落在 sessions 根内：照常水合（遏制不误伤旧存档）', () => {
  const root = makeRoot();
  mkdirSync(join(root, 'attachments'));
  const inside = join(root, 'attachments', 'note.txt');
  writeFileSync(inside, 'legacy', 'utf8');

  const files = filesAfterBuild(root, [{ name: 'ok', mediaType: 'text/plain', path: inside }]);
  assert.equal(files[0]?.data, Buffer.from('legacy').toString('base64'));
});

test('工作区内 junction 指向区外：相对 path 经真实路径判定后被拒绝', () => {
  const root = makeRoot();
  const outside = makeRoot();
  mkdirSync(join(root, 'attachments'));
  writeFileSync(join(outside, 'secret.txt'), 'OUTSIDE', 'utf8');
  const link = join(root, 'attachments', 'link');
  linkDir(outside, link);
  try {
    const files = filesAfterBuild(root, [
      { name: 'leak', mediaType: 'text/plain', path: 'attachments/link/secret.txt' },
    ]);
    assert.deepEqual(files, []);
  } finally {
    removeLink(link);
  }
});

test('无 attachmentRoot：不水合绝对 path（没有上界就没有遏制）', () => {
  const outside = makeRoot();
  const secret = join(outside, 'secret.txt');
  writeFileSync(secret, 'OUTSIDE', 'utf8');

  const files = filesAfterBuild(undefined, [{ name: 'f', mediaType: 'text/plain', path: secret }]);
  assert.equal(files[0]?.data, undefined);
  assert.equal(files[0]?.name, 'f', '信封保留');
});
