/**
 * 阶段3步骤3.2-d：回执验证模块入口的显式公开面。
 *
 * 判据：静态门面（兼容 API）、可注入实例服务（工作流）、纯静态 RFC3161 复核器
 * 都从 `./receipts` 子路径显式导出；core 不参与复核实现，fake reader 可隔离验证。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import {
  AuditPackVerifier,
  AuditPacks,
  Rfc3161Verifier,
  type ArtifactReader,
} from '../../src/receipts.ts';

test('模块入口显式导出静态门面、实例服务与纯静态 RFC3161 复核器', () => {
  assert.equal(typeof AuditPacks.verify, 'function');
  assert.equal(typeof AuditPacks.verifyFile, 'function');
  assert.equal(typeof AuditPackVerifier, 'function');
  assert.equal(typeof Rfc3161Verifier.verify, 'function');
});

test('AuditPackVerifier 可由 fake ArtifactReader 构造（工作流注入面不绑死文件系统）', () => {
  const calls: string[] = [];
  const reader: ArtifactReader = {
    exists: () => false,
    forEachLine: (path, onLine) => {
      calls.push(path);
      onLine('');
    },
  };
  const verifier = new AuditPackVerifier(reader);
  assert.equal(typeof verifier.verify, 'function');
  assert.equal(typeof verifier.verifyFile, 'function');
  assert.deepEqual(calls, [], '构造期不得触发读取');
});
