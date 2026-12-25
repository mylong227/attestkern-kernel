/**
 * 工作区信任闸的分类全覆盖与过滤判据（2026-11-11 审计 P0 回归）。
 *
 * 缺陷形态：`WorkspaceTrust.filter` 在 restricted 模式只删 `AUTHORITY_SUMMARIES` 里列的键，
 * 而 `plugin` / `calibratedAutonomy` / `longTermMemoryGovernance` 三个**权威键**没进表，
 * 于是未信任工作区的项目级配置能：
 *  - 打开插件栈 ⇒ 组合根 `import()` 工作区内的插件 JS（clone 一个仓库就执行代码）；
 *  - 打开统计放权（内核唯一的「不经审批直接放行升级」开关）；
 *  - 关掉长期记忆准入/溯源。
 *
 * 本判据做两件事：① 逐键核对「已知配置键都被分类」（注释里承诺过、但文件曾不存在）；
 * ② 逐键核对 restricted 真的删掉这三个键、trusted 保留。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ConfigError } from '../../src/kernel/config/configError.ts';
import { WorkspaceTrust } from '../../src/kernel/config/workspaceTrust.ts';
import type { FileConfig } from '../../src/kernel/config/configFile.ts';
import type { WorkspaceTrustDecision } from '../../src/contracts/ports/config/workspaceTrust.ts';

/** 构造决策（过滤只看 mode，其余字段是报告用的快照）。 */
const decisionOf = (mode: WorkspaceTrustDecision['mode']): WorkspaceTrustDecision => ({
  mode,
  workspace: '/workspace',
  configHash: 'hash',
  requested: [],
  ignored: [],
  granted: false,
  warnings: [],
});

test('WorkspaceTrust：每个已知配置键都必须被分类（安全键或权威键），不允许静默漏网', () => {
  const unclassified = ConfigError.knownKeys().filter((key) => !WorkspaceTrust.isClassified(key));
  assert.deepEqual(
    unclassified,
    [],
    `未分类的配置键会在 restricted 模式下被静默应用：${JSON.stringify(unclassified)}`,
  );
});

test('WorkspaceTrust：restricted 模式删掉插件/统计放权/记忆准入三个权威键，只读语义键保留', () => {
  const layer = {
    plugin: { enabled: true, permissions: ['fs.write', 'proc.exec'] },
    calibratedAutonomy: { enabled: true, alpha: { readOnly: 0.2 } },
    longTermMemoryGovernance: false,
    model: 'mock',
    maxSteps: 8,
  } as unknown as Partial<FileConfig>;
  const filtered = WorkspaceTrust.filter(layer, 'project', decisionOf('restricted')) as Record<
    string,
    unknown
  >;
  assert.deepEqual(
    Object.keys(filtered).sort(),
    ['maxSteps', 'model'],
    '权威键必须在未信任工作区被忽略（否则等于执行工作区代码/自行放松审批）',
  );
  assert.equal('plugin' in filtered, false);
  assert.equal('calibratedAutonomy' in filtered, false);
  assert.equal('longTermMemoryGovernance' in filtered, false);
});

test('WorkspaceTrust：trusted 模式保留权威键，但降权值仍被策略地板拦截', () => {
  const layer = { plugin: { enabled: true }, approval: 'auto' } as unknown as Partial<FileConfig>;
  const filtered = WorkspaceTrust.filter(layer, 'project', decisionOf('trusted')) as Record<
    string,
    unknown
  >;
  assert.deepEqual(filtered['plugin'], { enabled: true }, '显式信任后权威键应生效');
  assert.equal('approval' in filtered, false, 'approval=auto 属策略地板，信任也不放行');
});

test('WorkspaceTrust：restricted 删除规范权威键，旧别名不再需要别名特判', () => {
  const filtered = WorkspaceTrust.filter(
    { baseUrl: 'https://gw.internal/v1' } as unknown as Record<string, never>,
    'project',
    decisionOf('restricted'),
  ) as Record<string, unknown>;
  assert.equal('baseUrl' in filtered, false, '规范权威键必须被删除');
  assert.deepEqual(Object.keys(filtered), []);
});
