import type { ZodType } from 'zod';
import type { ShapeCheck } from '../../foundation/shape/shapeCheck.ts';
import { builtinDefaults } from '../util/api/defaults.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/** 配置段守卫（纯静态类：规格数据进、错误消息出，无状态可并发复用）。 */
export class ConfigSectionGuard {
  // 纯静态工具类：私有构造器只为禁止实例化，任何运行路径都不会调用它。
  /* v8 ignore next */
  private constructor() {}

  /** 文件入口沿用带段名和数组下标的首错提示，规则与启动切片共用。 */
  public static validateSchema(name: string, schema: ZodType, value: unknown): string | undefined {
    if (value === undefined) return undefined;
    // 只有决策和媒体的文件诊断沿用带截断值的旧格式。SDK 错误仍只返回字段路径。
    const showValue = name === 'decisionEngine' || name === 'media';
    const result = schema.safeParse(value, { reportInput: showValue });
    if (result.success) return undefined;
    const [issue] = result.error.issues;
    if (!issue) return `${name} 配置非法`;
    // 整个字符串列表的类型错误指向字段，规则对象的错误保留具体下标。
    const listItem = issue.code === 'invalid_type' && issue.expected === 'string' && typeof issue.path.at(-1) === 'number';
    if (name === 'modelRouter' && issue.path[0] === 'roles' && issue.path.length === 2) {
      return `modelRouter.roles["${String(issue.path[1])}"] ${issue.message}`;
    }
    const path = name + (listItem ? issue.path.slice(0, -1) : issue.path).map(key =>
      typeof key === 'number' ? `[${key}]` : `.${String(key)}`,
    ).join('');
    if (issue.code === 'unrecognized_keys') {
      if (name === 'modelRouter') return `${path} 含未知键 "${issue.keys[0]}"`;
      if (showValue) return `${path} 含未知 key '${issue.keys[0]}'`;
      const label = name === 'ssrfPolicy' || name === 'plugin' ? '未知 key' : '未知配置项';
      return `${path} 含${label} "${issue.keys[0]}"`;
    }
    if (showValue && typeof issue.input === 'string') {
      const text = `"${issue.input}"`;
      const preview = text.length > 60 ? `${text.slice(0, 57)}…` : text;
      return `${path} ${issue.message}（收到 ${preview}）`;
    }
    return `${path} ${issue.message}`;
  }

  /**
   * 读取出厂默认值数据文件并做形状守卫（模块加载期调用：缺失/非法即抛，安全默认档不静默降级）。
   *
   * 2026-12-12 CR P2-9：四个段校验器此前各写一份「existsSync + readFileSync + JSON.parse +
   * 形状守卫 + v8 ignore」的 IIFE（第二份即收敛信号）。现在统一走 `builtinDefaults`
   * （包根定位 + 结果缓存 + 缺失/坏 JSON 的 fail-closed 已由它保证），本方法只追加形状守卫。
   * @param name `defaults/` 下的相对文件名（不含 `.json`，如 `kernel/context-policy`）。
   * @param shape 形状守卫（同时充当类型收窄）。
   * @param shapeHint 形状非法时的修复提示。
   * @returns 已收窄的默认值对象。
   * @throws AttestError 文件缺失、JSON 非法或形状不符时（`CONFIG_ERROR`）。
   */
  public static loadDefaults<T>(name: string, shape: ShapeCheck<T>, shapeHint: string): T {
    const raw = builtinDefaults.json(name);
    if (!shape(raw)) {
      throw new AttestError(ErrorCode.CONFIG_ERROR, `defaults/${name}.json 形状非法（${shapeHint}）`);
    }
    return raw;
  }
}
