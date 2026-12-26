/**
 * 内核核心不变量的属性化判据（R11/L，2026-11-15）。
 *
 * 预研与口径见 `history/PLAN-2026-11-L.md`：seed 固定可复现、失败打印 seed/case、结论只写
 * 「生成器覆盖域内 0/N 违反」。样本量：`PROPERTY_CASES`（缺省 50；深度跑 500+）。
 *
 * 覆盖三条属性：
 *  1. 压缩确定性：同输入两次压缩逐字节相同；不抛错；首个用户请求仍可见；
 *  2. 回滚前缀一致：随机事件流 + 随机快照点；回滚后事件流严格等于前缀；
 *  3. 工具参数解析：合法 JSON 的随机变异不抛错；成功解析必为对象；合法输入不过度修复。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { rng, type Random } from './harness.ts';
import { ContextCompactor } from '../../src/kernel/context/compaction/contextCompactor.ts';
import { CheckpointManager } from '../../src/kernel/adapters/storage/checkpointManager.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import { ToolArgumentParser } from '../../src/kernel/adapters/model/toolArgumentParser.ts';
import type { ModelMessage } from '../../src/contracts/ports/model/model.ts';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';

/** 样本量（CI 缺省 50；深度用 PROPERTY_CASES=500）；非法值 fail-closed。 */
const rawCases = Number(process.env['PROPERTY_CASES'] ?? '50');
if (!Number.isInteger(rawCases) || rawCases < 1) {
  throw new Error(`PROPERTY_CASES 必须是正整数（收到 ${String(process.env['PROPERTY_CASES'])})`);
}
const CASES = rawCases;
/** 可复现种子（非法值 fail-closed）。 */
const rawSeed = Number(process.env['PROPERTY_SEED'] ?? '20261115');
if (!Number.isInteger(rawSeed)) {
  throw new Error(`PROPERTY_SEED 必须是整数（收到 ${String(process.env['PROPERTY_SEED'])})`);
}
const SEED = rawSeed;

// M98：唯一 RNG = harness `rng()`（int 双端含）；调用点已按 max-exclusive → 双端含换算，seed 基线随之重录（RESIDUAL §4 留痕）。
/** 造一条随机文本（长/短混合，覆盖压缩触发与不触发两态）。 */
const randomText = (random: Random, prefix: string): string => {
  const long = random.bool();
  const noise = long ? 'x'.repeat(random.int(50, 899)) : 'y'.repeat(random.int(0, 39));
  return `${prefix} ${random.int(0, 999)} ${noise}`;
};

test('P1 压缩确定性：随机转录两次压缩逐字节一致，且首个用户请求不消失', async () => {
  let violations = 0;
  let detail = '';
  let headEmptyCount = 0;
  let compactedCount = 0;
  let systemCount = 0;
  for (let index = 0; index < CASES; index += 1) {
    const random = rng((SEED + index) >>> 0);
    const rounds = random.int(2, 11);
    const messages: ModelMessage[] = [];
    const hasSystem = random.int(0, 3) === 0;
    if (hasSystem) {
      systemCount += 1;
      messages.push({ role: 'system', content: '常驻指令：必须引用证据，不得省略。' });
    }
    let goal = '';
    for (let round = 0; round < rounds; round += 1) {
      const user = randomText(random, `任务目标-${String(round)}`);
      if (round === 0) goal = user.slice(0, 24).trim();
      messages.push({ role: 'user', content: user });
      messages.push({ role: 'assistant', content: randomText(random, `答复-${String(round)}`) });
    }
    // 显式覆盖「head 为空」分支：一半样本让 keepRecent 覆盖全部消息（旧缺陷所在）。
    const forceHeadEmpty = random.bool();
    if (forceHeadEmpty) headEmptyCount += 1;
    const keepRecent = forceHeadEmpty ? messages.length + random.int(0, 1) : random.int(2, 8);
    const compactor = new ContextCompactor({
      maxTokens: random.int(300, 2999),
      keepRecent,
      deterministicShrink: true,
    });
    try {
      const first = await compactor.compact(messages, undefined, undefined, false);
      const second = await compactor.compact(messages, undefined, undefined, false);
      if (first.compacted) compactedCount += 1;
      const firstJson = JSON.stringify(first.messages);
      const secondJson = JSON.stringify(second.messages);
      if (firstJson !== secondJson) {
        violations += 1;
        detail = `seed=${String(SEED + index)} case=${String(index)} 两次压缩不一致`;
        break;
      }
      if (!firstJson.includes(goal)) {
        violations += 1;
        detail = `seed=${String(SEED + index)} case=${String(index)} 首个用户请求丢失（trim 后）`;
        break;
      }
      if (hasSystem && !firstJson.includes('常驻指令')) {
        violations += 1;
        detail = `seed=${String(SEED + index)} case=${String(index)} 前导 system 丢失`;
        break;
      }
    } catch (error) {
      violations += 1;
      detail = `seed=${String(SEED + index)} case=${String(index)} 抛错: ${String(error)}`;
      break;
    }
  }
  assert.equal(violations, 0, `P1 违反 ${String(violations)}/${String(CASES)}：${detail}`);
  assert.ok(headEmptyCount >= Math.ceil(CASES / 4), '生成器必须覆盖足量 head 为空分支');
  assert.ok(compactedCount > 0, '生成器必须覆盖真实压缩（compacted=true）分支');
  assert.ok(systemCount > 0, '生成器必须覆盖带前导 system 的输入');
});

/** 造一条最小会话事件（属性测试只关心事件流的字节与长度）。 */
const eventOf = (index: number, role: 'user' | 'assistant'): SessionEvent => ({
  id: `e-${String(index)}`,
  type: role,
  sessionId: 's1',
  timestamp: new Date(1_700_000_000_000 + index).toISOString(),
  payload: { content: `事件-${String(index)}` },
});

test('P2 回滚前缀一致：随机快照点回滚后事件流严格等于快照前缀', async () => {
  let violations = 0;
  let detail = '';
  for (let index = 0; index < CASES; index += 1) {
    const random = rng((SEED + 10_000 + index) >>> 0);
    const total = random.int(3, 39);
    const snapshotAt = random.int(1, total);
    const events = Array.from({ length: total }, (_, position) =>
      eventOf(position, position % 2 === 0 ? 'user' : 'assistant'),
    );
    const prefix = events.slice(0, snapshotAt);
    const storage = new MemoryStorage();
    const stateDir = mkdtempSync(join(tmpdir(), 'attestkern-prop-ckpt-'));
    const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-prop-ws-'));
    try {
      await storage.save('s1', prefix);
      const manager = new CheckpointManager(storage, { workspaceRoot, stateDir });
      await manager.snapshot('s1', 'cp');
      await storage.save('s1', events);
      await manager.rollback('s1', 'cp');
      const restored = await storage.load('s1');
      if (JSON.stringify(restored) !== JSON.stringify(prefix)) {
        violations += 1;
        detail = `seed=${String(SEED + 10_000 + index)} case=${String(index)} 前缀不一致`;
        break;
      }
      // fail-closed：不存在的标签必须拒绝，而不是静默用最新快照顶替。
      await assert.rejects(manager.rollback('s1', 'missing'));
    } catch (error) {
      violations += 1;
      detail = `seed=${String(SEED + 10_000 + index)} case=${String(index)} 抛错: ${String(error)}`;
      break;
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
      rmSync(workspaceRoot, { recursive: true, force: true });
    }
  }
  assert.equal(violations, 0, `P2 违反 ${String(violations)}/${String(CASES)}：${detail}`);
}, 120_000);

test('P3 工具参数解析：随机变异不抛错、成功解析必为对象、合法输入不被过度修复', () => {
  let violations = 0;
  let repaired = 0;
  let rejected = 0;
  let control = 0;
  let detail = '';
  for (let index = 0; index < CASES * 4; index += 1) {
    const random = rng((SEED + 20_000 + index) >>> 0);
    const source = {
      path: `src/f-${String(random.int(0, 99))}.ts`,
      line: random.int(1, 499),
      ok: random.bool(),
      text: random.bool() ? `内容 ${String(random.int(0, 999))}` : 'plain',
    };
    const valid = JSON.stringify(source);
    let mutated = valid;
    const operation = random.int(0, 4);
    // at 有意保留双端含语义（0..len 含 len）：覆盖「变异点 = 串尾」的追加路径
    // （review-r13 P2-6——旧 SeededRandom 为 max-exclusive，此处不做 −1 换算是保留扩展
    // 而非遗漏；op0/op3 在 at=len 时为 no-op，属合法变异分布的一部分）。
    const at = random.int(0, mutated.length);
    if (operation === 0 && mutated.length > 2) {
      mutated = mutated.slice(0, at) + mutated.slice(at + 1);
    } else if (operation === 1) {
      mutated = `${mutated.slice(0, at)}${random.pick(['{', '}', '[', ']', '"', ',', ':'])}${mutated.slice(at)}`;
    } else if (operation === 2) {
      mutated = `${mutated.slice(0, at)}${random.pick(['x', ' ', '\\'])}${mutated.slice(at + 1)}`;
    } else if (operation === 3) {
      mutated = mutated.slice(0, Math.max(1, at));
    } else if (operation === 4) {
      // 控制组：合法 JSON 原样输入，必须「零修复、逐字段等价」。
      control += 1;
    }
    try {
      const parsed = ToolArgumentParser.parseDetailed(mutated);
      if (parsed.error !== undefined) {
        rejected += 1;
      } else if (parsed.repaired === true) {
        repaired += 1;
      }
      if (
        parsed.error === undefined &&
        (typeof parsed.arguments !== 'object' || parsed.arguments === null || Array.isArray(parsed.arguments))
      ) {
        violations += 1;
        detail = `case=${String(index)} 成功解析却不是对象`;
        break;
      }
      if (operation === 4) {
        if (parsed.repaired !== undefined) {
          violations += 1;
          detail = `case=${String(index)} 合法 JSON 被标记为修复`;
          break;
        }
        assert.deepEqual(parsed.arguments, source, `case=${String(index)} 合法输入被改写`);
      }
    } catch (error) {
      violations += 1;
      detail = `case=${String(index)} 抛错: ${String(error)}`;
      break;
    }
  }
  assert.equal(violations, 0, `P3 违反：${detail}`);
  assert.ok(repaired > 0, '生成器必须覆盖到「可修复」类输入');
  assert.ok(rejected > 0, '生成器必须覆盖到「不可修复」类输入');
  assert.ok(control > 0, '生成器必须覆盖到「合法输入零修复」对照组');
});



