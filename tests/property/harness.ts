/**
 * 确定性属性测试骨架（M12，零第三方依赖）。
 *
 * 为什么不用 fast-check：本仓的纪律是「零新依赖 + 可复现」；属性测试需要的能力很小——
 * 一个带种子的 RNG、一个固定试次的循环、失败时打印 seed/trial。足够覆盖代数不变量
 * （幂等、交换、单调、最优性、确定性），且失败可逐位复现。
 *
 * 用法：
 * ```ts
 * import { test } from 'vitest';
 * import { property, rng } from './harness.ts';
 *
 * test('idempotent', () => {
 *   property('jcs 幂等', 0x5eed, 200, (random) => {
 *     const value = random.json(3);
 *     assert.equal(Jcs.serialize(JSON.parse(Jcs.serialize(value))), Jcs.serialize(value));
 *   });
 * });
 * ```
 */

/** 带种子的确定性随机源（mulberry32）。 */
export interface Random {
  /** [0,1) 浮点。 */
  next(): number;
  /** [min,max] 整数（含端点；min≤max）。 */
  int(min: number, max: number): number;
  /** 以概率 p 返回 true（缺省 0.5）。 */
  bool(p?: number): boolean;
  /** 从非空数组均匀取一个。 */
  pick<T>(items: readonly T[]): T;
  /** 生成一个 JSON 值（深度 ≤ depth）。 */
  json(depth: number): unknown;
  /** 生成一个可打印字符串（可含代理项、控制字符、CJK）。 */
  string(maxLength?: number): string;
}

/** 构造确定性随机源。 */
export const rng = (seed: number): Random => {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const random: Random = {
    next,
    int: (min, max) => min + Math.floor(next() * (max - min + 1)),
    bool: (p = 0.5) => next() < p,
    pick: <T>(items: readonly T[]): T => {
      if (items.length === 0) throw new Error('pick: 空数组');
      return items[Math.floor(next() * items.length)] as T;
    },
    string: (maxLength = 12) => {
      const length = random.int(0, maxLength);
      const chars: string[] = [];
      for (let index = 0; index < length; index += 1) {
        const kind = random.int(0, 8);
        if (kind === 0) chars.push(String.fromCharCode(random.int(0, 0x1f)));
        else if (kind === 1) chars.push(String.fromCharCode(random.int(0xd800, 0xdfff)));
        else if (kind === 2) chars.push(String.fromCodePoint(random.int(0x4e00, 0x4e2f)));
        else if (kind === 3) chars.push(random.pick(['"', '\\', '\n', '\r', '\t']));
        else chars.push(String.fromCharCode(random.int(0x20, 0x7e)));
      }
      return chars.join('');
    },
    json: (depth: number): unknown => {
      if (depth <= 0) {
        const primitive = random.int(0, 4);
        if (primitive === 0) return null;
        if (primitive === 1) return random.bool();
        if (primitive === 2) return random.int(-1000, 1000) / (random.bool() ? 1 : 100);
        if (primitive === 3) return random.string();
        return -0;
      }
      if (random.bool(0.35)) {
        return Array.from({ length: random.int(0, 4) }, () => random.json(depth - 1));
      }
      const record: Record<string, unknown> = {};
      const count = random.int(0, 5);
      for (let index = 0; index < count; index += 1) {
        record[random.string(6)] = random.json(depth - 1);
      }
      return record;
    },
  };
  return random;
}

/**
 * 跑一组属性；失败时把 seed/trial 写进错误，便于逐位复现。
 * @param name 属性名（失败信息用）。
 * @param seed 固定种子（同一 seed 永远同一组用例）。
 * @param trials 试次（正整数）。
 * @param run 单次断言（抛错即失败）。
 */
export const property = (
  name: string,
  seed: number,
  trials: number,
  run: (random: Random, trial: number) => void,
): void => {
  if (!Number.isInteger(trials) || trials < 1) throw new Error('property: trials 必须是正整数');
  for (let trial = 0; trial < trials; trial += 1) {
    const random = rng((seed + trial * 0x9e3779b1) >>> 0);
    try {
      run(random, trial);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`属性「${name}」失败（seed=${String(seed)}, trial=${String(trial)}）：${reason}`);
    }
  }
}
