import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { LongTaskSpec } from "../longTaskCatalog/longTaskSpec.ts";
import type { LongTaskTier } from "../longTaskCatalog/longTaskTier.ts";
import type { LongTaskValidation } from "../longTaskCatalog/longTaskValidation.ts";
import { ID_PATTERN, MAX_MAX_TOKENS, MAX_TIMEOUT_MS, MIN_MAX_TOKENS, MIN_TIMEOUT_MS } from "./longTaskCatalogValues.ts";
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';
import { ErrorMessage } from '../../../foundation/errorMessage.ts';

export class LongTaskCatalog {
  private readonly files: Pick<typeof import('node:fs'), 'existsSync' | 'readFileSync' | 'readdirSync' | 'statSync'>;

  public constructor(files: LongTaskCatalog['files']) {
    this.files = files;
  }

  /** 任务目录缺省值（相对仓库根）。 */
  public readonly DEFAULT_TASKS_DIR = join('scripts', 'eval', 'long-tasks');

  /**
   * 校验一个任务 JSON。
   * @param raw 解析后的 JSON（未知形状一律拒绝）。
   * @returns 校验结果（错误逐条可读）。
   */
  public validate(raw: unknown): LongTaskValidation {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return { ok: false, errors: [`任务必须是 JSON 对象`], spec: undefined };
    }
    const record = raw as Record<string, unknown>;
    const errors: string[] = [];
    const id = record['id'];
    const prompt = record['prompt'];
    const repo = record['repo'];
    const verifyCommand = record['verifyCommand'];
    const expectedFiles = record['expectedFiles'];
    const timeoutMs = record['timeoutMs'];
    const maxTokens = record['maxTokens'];
    const tier = record['tier'];
    if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
      errors.push(`id 必须是 ^[a-z0-9][a-z0-9-]{0,63}$ 的字符串`);
    }
    if (typeof prompt !== 'string' || prompt.trim() === '') errors.push(`prompt 必须是非空字符串`);
    if (typeof repo !== 'string' || !ID_PATTERN.test(repo)) {
      errors.push(`repo 必须是 fixture 目录名（^[a-z0-9][a-z0-9-]{0,63}$）`);
    }
    if (typeof verifyCommand !== 'string' || verifyCommand.trim() === '') {
      errors.push(`verifyCommand 必须是非空字符串（没有机械验收不算成功）`);
    }
    const files = this.expectedFilesOf(expectedFiles, errors);
    if (typeof timeoutMs !== 'number' || !Number.isInteger(timeoutMs)) {
      errors.push(`timeoutMs 必须是整数毫秒`);
    } else if (timeoutMs < MIN_TIMEOUT_MS || timeoutMs > MAX_TIMEOUT_MS) {
      errors.push(`timeoutMs 必须在 ${String(MIN_TIMEOUT_MS)}..${String(MAX_TIMEOUT_MS)} 之间`);
    }
    if (typeof maxTokens !== 'number' || !Number.isInteger(maxTokens)) {
      errors.push(`maxTokens 必须是整数`);
    } else if (maxTokens < MIN_MAX_TOKENS || maxTokens > MAX_MAX_TOKENS) {
      errors.push(`maxTokens 必须在 ${String(MIN_MAX_TOKENS)}..${String(MAX_MAX_TOKENS)} 之间`);
    }
    // 难度分档（R5）：可缺省（旧任务归 L1）；给了就必须是三档之一——fail-closed。
    const TIER_VALUES = ['L1', 'L2', 'L3'] as const;
    let resolvedTier: LongTaskTier = 'L1';
    if (tier !== undefined) {
      if (typeof tier !== 'string' || !(TIER_VALUES as readonly string[]).includes(tier)) {
        errors.push(`tier 必须是 ${TIER_VALUES.join('/')} 之一（缺省 L1）`);
      } else {
        resolvedTier = tier as LongTaskTier;
      }
    }
    // 人类预估时长（R5 时间窗口径）：可缺省（未标注不进时间窗统计）；给了必须正数。
    const humanMinutes = record['humanMinutes'];
    let resolvedMinutes: number | undefined;
    if (humanMinutes !== undefined) {
      if (typeof humanMinutes !== 'number' || !Number.isFinite(humanMinutes) || humanMinutes <= 0) {
        errors.push(`humanMinutes 必须是正数（分钟；缺省 undefined = 未标注）`);
      } else {
        resolvedMinutes = humanMinutes;
      }
    }
    if (errors.length > 0) {
      return { ok: false, errors, spec: undefined };
    }
    return {
      ok: true,
      errors: [],
      spec: {
        id: id as string,
        prompt: (prompt as string).trim(),
        repo: repo as string,
        verifyCommand: (verifyCommand as string).trim(),
        expectedFiles: files,
        timeoutMs: timeoutMs as number,
        maxTokens: maxTokens as number,
        tier: resolvedTier,
        ...(resolvedMinutes !== undefined ? { humanMinutes: resolvedMinutes } : {}),
      },
    };
  }

  /**
   * 加载一个任务目录下的全部 `*.json`（按文件名排序，保证确定性）。
   * @param tasksDir 目录（通常是 `scripts/eval/long-tasks`，其下 `tasks/`）。
   * @returns 任务数组（id 唯一；任何一项非法即抛错，不跳过）。
   */
  public load(tasksDir: string): readonly LongTaskSpec[] {
    const dir = resolve(tasksDir, 'tasks');
    if (!this.files.existsSync(dir) || !this.files.statSync(dir).isDirectory()) {
      throw new AttestError(ErrorCode.NOT_FOUND, `任务目录不存在：${String(dir)}`);
    }
    const files = this.files.readdirSync(dir)
      .filter((name) => name.endsWith('.json'))
      .sort();
    if (files.length === 0) {
      throw new AttestError(ErrorCode.NOT_FOUND, `任务目录没有 JSON：${String(dir)}`);
    }
    const specs: LongTaskSpec[] = [];
    const errors: string[] = [];
    for (const name of files) {
      const path = join(dir, name);
      let parsed: unknown;
      try {
        parsed = JSON.parse(this.files.readFileSync(path, 'utf8').replace(/^\uFEFF/u, ''));
      } catch (error) {
        errors.push(`${String(name)}: JSON 解析失败（${ErrorMessage.of(error)}）`);
        continue;
      }
      const result = this.validate(parsed);
      if (!result.ok || result.spec === undefined) {
        errors.push(...result.errors.map((message) => `${name}: ${message}`));
        continue;
      }
      specs.push(result.spec);
    }
    const seen = new Set<string>();
    for (const spec of specs) {
      if (seen.has(spec.id)) errors.push(`重复任务 id：${String(spec.id)}`);
      seen.add(spec.id);
    }
    if (errors.length > 0) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, `任务清单非法（${String(errors.length)} 项）：\n${String(errors.join('\n'))}`);
    }
    return specs;
  }

  /**
   * 过滤任务（`--only` 白名单；未知 id 直接抛错，避免「跑了个空集还以为通过」）。
   * @param specs 全量任务。
   * @param only 只跑这些 id（undefined 表示全量）。
   * @returns 过滤后的任务。
   */
  public filter(
    specs: readonly LongTaskSpec[],
    only?: readonly string[],
  ): readonly LongTaskSpec[] {
    if (only === undefined || only.length === 0) return specs;
    const known = new Set(specs.map((spec) => spec.id));
    const unknown = only.filter((id) => !known.has(id));
    if (unknown.length > 0) throw new AttestError(ErrorCode.INTERNAL_ERROR, `--only 含未知任务 id：${String(unknown.join(', '))}`);
    const keep = new Set(only);
    return specs.filter((spec) => keep.has(spec.id));
  }

  /**
   * 校验 expectedFiles（必须是仓库内相对路径，拒绝绝对路径与 `..`）。
   * @param raw 原始字段。
   * @param errors 错误累积数组（就地追加）。
   * @returns 规范化后的文件列表；非法时为空数组。
   */
  private expectedFilesOf(raw: unknown, errors: string[]): readonly string[] {
    if (!Array.isArray(raw)) {
      errors.push(`expectedFiles 必须是非空数组`);
      return [];
    }
    // 空数组 = 纯代码修复任务（交付物由 verifyCommand 判定，没有可推导的产物文件）。
    // 2026-11-15（R9）：此前空数组被拒，迫使 12 个代码修复任务声明 `out/selftest.json`
    // ——而提示词从未要求该文件（只有参考解在 require 时写它），任务在规格上不可解。
    if (raw.length === 0) return [];
    const out: string[] = [];
    for (const item of raw) {
      if (typeof item !== 'string' || item.trim() === '') {
        errors.push(`expectedFiles 的每一项必须是非空字符串`);
        continue;
      }
      const path = item.trim().replace(/\\/gu, '/');
      const segments = path.split('/');
      if (
        path.startsWith('/') ||
        /^[A-Za-z]:/u.test(path) ||
        segments.some((segment) => segment === '..' || segment === '')
      ) {
        errors.push(`expectedFiles 含越界/绝对路径：${String(item)}`);
        continue;
      }
      if (!out.includes(path)) out.push(path);
    }
    return out;
  }
}

export const longTaskCatalog = new LongTaskCatalog({ existsSync, readFileSync, readdirSync, statSync });
