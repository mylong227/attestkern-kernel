/**
 * 审批缓存键的无损性判据（2026-11-08 审计 P0：缓存键碰撞）。
 *
 * 缺陷回顾：`CachedApproval` 旧键 = `canonicalKeyOf(canonicalizeCommand(target))`，
 * 而 `canonicalizeCommand` 的 canonical 形态**故意丢掉引号定界符**，于是
 * `echo 'a && rm -rf ~'` 与 `echo a && rm -rf ~` 折叠成同一个键——一次对良性引号命令的
 * 人工放行，就静默授权了后面那条任意复合命令。
 *
 * 判据：
 *  1. `cacheKeyOf` 对引号/转义/元字符/词边界任一不同都给出不同键；
 *  2. 门禁级：缓存命中不得跨过「加了引号」这条边界（必须重新问审批并服从 deny）；
 *  3. 既有「加不加引号不改变 canonical」的**非缓存**契约保持不变（不误伤别的用途）；
 *  4. `bash -lc "x"` / `bash -c "x"` / 裸 `x` 的严格去包装仍保留（不把命中率打回原点）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { CachedApproval } from '../../src/kernel/adapters/approval/cachedApproval.ts';
import {
  CommandCanonicalizer,
  commandCanonicalizer,
} from '../../src/kernel/adapters/approval/commandCanonicalizer.ts';
import { TOOL_NAMES } from '../../src/contracts/ports/tool/toolNames.ts';
import type { ApprovalDecision } from '../../src/contracts/ports/runtime/approval/approvalDecision.ts';
import type { ApprovalPort } from '../../src/contracts/ports/runtime/approval/approvalPort.ts';
import type { ApprovalRequest } from '../../src/contracts/ports/runtime/approval/approvalRequest.ts';

/** 记录型审批端口替身：按调用序返回预设裁决（用尽后 deny）。 */
class RecordingApproval implements ApprovalPort {
  public readonly name = 'recording';
  public readonly targets: string[] = [];

  public constructor(private readonly decisions: readonly ApprovalDecision[]) {}

  public async decide(request: ApprovalRequest): Promise<ApprovalDecision> {
    this.targets.push(request.target);
    return this.decisions[this.targets.length - 1] ?? 'deny';
  }
}

/** 规范化（丢引号）形态——只用于验证「非缓存用途的既有契约没被削弱」。 */
const lossyCanonicalKey = (command: string): string =>
  commandCanonicalizer.canonicalKeyOf(commandCanonicalizer.canonicalizeCommand(command));

const requestOf = (target: string): ApprovalRequest => ({
  sessionId: 'sess-cache-key',
  toolName: TOOL_NAMES.shell,
  target,
});

test('cacheKeyOf：引号/元字符结构不同 ⇒ 键不同（审计里的碰撞对全部拆开）', () => {
  const pairs: readonly (readonly [string, string])[] = [
    [`echo 'a && rm -rf ~'`, 'echo a && rm -rf ~'],
    [`echo "a; rm -rf ~"`, 'echo a; rm -rf ~'],
    [`echo '$(rm -rf ~)'`, 'echo $(rm -rf ~)'],
    [`cat 'a b'`, 'cat a b'],
    [`printf "x\\ny"`, 'printf x y'],
  ];
  for (const [quoted, unquoted] of pairs) {
    const a = commandCanonicalizer.cacheKeyOf(quoted);
    const b = commandCanonicalizer.cacheKeyOf(unquoted);
    assert.notEqual(a, b, `缓存键碰撞：${quoted} 与 ${unquoted} 必须不同键`);
    // 同一输入必须稳定（可缓存的前提）。
    assert.equal(a, commandCanonicalizer.cacheKeyOf(quoted));
  }
  // 独立实例与默认实例同口径（无状态）。
  assert.equal(new CommandCanonicalizer().cacheKeyOf(`echo 'a && b'`), commandCanonicalizer.cacheKeyOf(`echo 'a && b'`));
});

test('cacheKeyOf：复合命令不会再被「严格包装」误归一到脚本尾巴', () => {
  // `bash -c "rm -rf ~" ; echo ok` 的末尾是 echo ok；旧 lossy 规范化会把它当脚本 ⇒ 与
  // 直接审批 `echo ok` 同键。严格去包装要求中间词元全是开关，因此这里必须不同键。
  assert.notEqual(
    commandCanonicalizer.cacheKeyOf(`bash -c "rm -rf ~" ; echo ok`),
    commandCanonicalizer.cacheKeyOf('echo ok'),
  );
  // 内层含复合结构时同样不去包装。
  assert.notEqual(
    commandCanonicalizer.cacheKeyOf(`bash -lc 'echo hi && rm -rf ~'`),
    commandCanonicalizer.cacheKeyOf('echo hi'),
  );
});

test('cacheKeyOf：严格包装（bash/sh -c / -lc）仍与裸命令同键——命中率不回退', () => {
  const bare = commandCanonicalizer.cacheKeyOf('echo hi');
  assert.equal(commandCanonicalizer.cacheKeyOf(`bash -lc "echo hi"`), bare);
  assert.equal(commandCanonicalizer.cacheKeyOf(`bash -c "echo hi"`), bare);
  assert.equal(commandCanonicalizer.cacheKeyOf('/bin/sh -c "echo hi"'), bare);
});

test('既有 canonical 契约不变：非缓存用途仍「加不加引号不改变 canonical」', () => {
  assert.equal(lossyCanonicalKey(`echo 'a'`), lossyCanonicalKey('echo a'));
  assert.equal(lossyCanonicalKey('bash -lc "echo hi"'), lossyCanonicalKey('echo hi'));
  // 而缓存键必须能区分它们。
  assert.notEqual(commandCanonicalizer.cacheKeyOf(`echo 'a'`), commandCanonicalizer.cacheKeyOf('echo a'));
});

test('CachedApproval：引号形态的 allow 不得满足未加引号形态（门禁级）', async () => {
  const quoted = `echo 'a && rm -rf ~'`;
  const dangerous = 'echo a && rm -rf ~';
  const inner = new RecordingApproval(['allow', 'deny']);
  const cached = new CachedApproval(inner, { policyFingerprint: 'auto|restricted' });

  assert.equal(await cached.decide(requestOf(quoted)), 'allow');
  assert.equal(cached.misses, 1);

  // 关键断言：不同结构 ⇒ miss ⇒ 重新问审批 ⇒ 服从 deny（绝不从缓存拿 allow）。
  assert.equal(await cached.decide(requestOf(dangerous)), 'deny');
  assert.equal(cached.misses, 2);
  assert.equal(cached.hits, 0);
  assert.deepEqual(inner.targets, [quoted, dangerous]);

  // 完全相同的原文仍可命中（缓存仍然有效）。
  assert.equal(await cached.decide(requestOf(quoted)), 'allow');
  assert.equal(cached.hits, 1);
  assert.equal(inner.targets.length, 2);
});

test('CachedApproval：一次 allow 只属于批准它的会话（跨会话必须重新审批）', async () => {
  const inner = new RecordingApproval(['allow', 'deny']);
  const cached = new CachedApproval(inner);
  const request = requestOf('echo hi');

  assert.equal(await cached.decide({ ...request, sessionId: 'sess-a' }), 'allow');
  assert.equal(cached.hits, 0);
  // 同一会话重复同一动作：命中缓存，不再问审批。
  assert.equal(await cached.decide({ ...request, sessionId: 'sess-a' }), 'allow');
  assert.equal(cached.hits, 1);
  // 另一个会话：缓存键不同 ⇒ miss ⇒ 重新审批（inner 第二次返回 deny）。
  assert.equal(await cached.decide({ ...request, sessionId: 'sess-b' }), 'deny');
  assert.equal(cached.hits, 1);
  assert.equal(inner.targets.length, 2);
});

test('CachedApproval：非命令工具的原文目标仍然生效', async () => {
  const inner = new RecordingApproval(['allow']);
  const cached = new CachedApproval(inner);
  const request: ApprovalRequest = {
    sessionId: 's',
    toolName: TOOL_NAMES.writeFile,
    target: 'notes/a b.txt',
  };
  assert.equal(await cached.decide(request), 'allow');
  assert.equal(await cached.decide(request), 'allow');
  assert.equal(cached.hits, 1);
  assert.equal(inner.targets.length, 1);
});

test('CachedApproval：同一 target 不同载荷必须重新审批（run_code 类工具）', async () => {
  const inner = new RecordingApproval(['allow', 'allow']);
  const cached = new CachedApproval(inner);
  const base: ApprovalRequest = {
    sessionId: 's',
    toolName: TOOL_NAMES.runCode,
    target: TOOL_NAMES.runCode,
  };
  assert.equal(await cached.decide({ ...base, args: { code: 'console.log(1)' } }), 'allow');
  // 目标退化成了工具名，但载荷不同 ⇒ 不得复用上一次人工放行。
  assert.equal(await cached.decide({ ...base, args: { code: 'require("fs")' } }), 'allow');
  assert.equal(inner.targets.length, 2);
  assert.equal(cached.hits, 0);
  // 完全相同载荷才命中。
  assert.equal(await cached.decide({ ...base, args: { code: 'console.log(1)' } }), 'allow');
  assert.equal(inner.targets.length, 2);
  assert.equal(cached.hits, 1);
});

test('CachedApproval：discard 后迟到的 allow 不写回缓存', async () => {
  let release: ((decision: ApprovalDecision) => void) | undefined;
  const inner: ApprovalPort = {
    name: 'late',
    decide: () => new Promise<ApprovalDecision>((resolve) => { release = resolve; }),
  };
  const cached = new CachedApproval(inner);
  const request: ApprovalRequest = { sessionId: 's', toolName: TOOL_NAMES.shell, target: 'echo hi' };
  const pending = cached.decide(request);
  cached.discard(request);
  release?.('allow');
  assert.equal(await pending, 'allow');
  assert.equal(cached.size, 0, '超时放弃后不得把迟到裁决缓存给后续调用');
});
