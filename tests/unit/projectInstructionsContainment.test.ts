/**
 * 常驻指令的真实路径遏制（2026-12-12 CR5 P1 / R4-p14-1）。
 *
 * 判据：`@import` 与候选文件读取都走 realpath 遏制——工作区内的 junction/symlink 指向区外时，
 * 区外内容不得成为常驻 system 指令；区内正常文件不受影响。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test } from 'vitest';

import { ProjectInstructions } from '../../src/kernel/context/projectInstructions.ts';

const roots: string[] = [];
const makeRoot = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-instr-real-'));
  roots.push(root);
  return root;
};

/** 目录链接：Windows 用 junction（无需管理员），POSIX 用 dir symlink。 */
const linkDir = (target: string, link: string): void => {
  symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
};

const removeLink = (link: string): void => {
  rmSync(link, { recursive: true, force: true });
};

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

test('子目录级候选经 junction 指向区外：区外指令不得进入常驻 system 片段', async () => {
  const workspace = makeRoot();
  const outside = makeRoot();
  writeFileSync(join(outside, 'AGENTS.md'), 'OUTSIDE-SECRET-RULES', 'utf8');
  const linked = join(workspace, 'pkg');
  linkDir(outside, linked);
  try {
    const result = await ProjectInstructions.loadProjectInstructions({
      workspaceRoot: workspace,
      cwd: linked,
      home: '',
      includeLlmsTxt: false,
    });
    assert.equal(result, null, '区外内容不得被当成项目指令');
  } finally {
    removeLink(linked);
  }
});

test('@import 经 junction 指向区外：忽略并留结构化告警，区内引用照常展开', async () => {
  const workspace = makeRoot();
  const outside = makeRoot();
  writeFileSync(join(workspace, 'AGENTS.md'), 'project rules\n@import ./docs/inside.md\n@import ./link/secret.md', 'utf8');
  mkdirSync(join(workspace, 'docs'));
  writeFileSync(join(workspace, 'docs', 'inside.md'), 'INSIDE-IMPORTED', 'utf8');
  writeFileSync(join(outside, 'secret.md'), 'OUTSIDE-SECRET-IMPORT', 'utf8');
  const linked = join(workspace, 'link');
  linkDir(outside, linked);
  try {
    const result = await ProjectInstructions.loadProjectInstructions({
      workspaceRoot: workspace,
      cwd: workspace,
      home: '',
      includeLlmsTxt: false,
    });
    assert.ok(result !== null);
    assert.match(result.content, /project rules/u);
    assert.match(result.content, /INSIDE-IMPORTED/u, '区内 import 照常展开');
    assert.equal(result.content.includes('OUTSIDE-SECRET-IMPORT'), false, '区外 import 内容不得进入指令');
    assert.match(result.content, /已忽略越界引用/u);
  } finally {
    removeLink(linked);
  }
});

test('对照：真实区内的 AGENTS.md 与 llms.txt 照常加载（遏制不误伤）', async () => {
  const workspace = makeRoot();
  writeFileSync(join(workspace, 'AGENTS.md'), 'REAL-PROJECT-RULES', 'utf8');
  writeFileSync(join(workspace, 'llms.txt'), 'REAL-LLMS-INDEX', 'utf8');
  const result = await ProjectInstructions.loadProjectInstructions({
    workspaceRoot: workspace,
    cwd: workspace,
    home: '',
  });
  assert.ok(result !== null);
  assert.match(result.content, /REAL-PROJECT-RULES/u);
  assert.match(result.content, /REAL-LLMS-INDEX/u);
});
