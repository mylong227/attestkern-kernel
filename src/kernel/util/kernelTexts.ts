import { Shape } from './shapeGuard.ts';
import { TextCatalog } from './textCatalog.ts';
import { BootstrapTexts } from './bootstrapTexts.ts';

/**
 * 内核**通用文案目录**（`defaults/kernel-texts.json`）：不属于既有分域目录、但会出现在
 * 报错/日志/结果里的固定文本，统一按 `模块.上下文.类别.序号` 扁平键索引。
 *
 * ## 为什么要有一个「通用」目录
 *
 * `harness-texts`（模型提示）、`tool-texts`（工具定义）、`report-texts`（人读报告）、
 * `tool-result-texts`（工具交互）覆盖的是**有明确归属**的文案；诊断文案、校验报错、
 * 适配器失败说明此前散落在实现里。它们单独看是「诊断」，但同样是**可改的文本**：
 * 改一句提示不该重新发版，也不该在 300 个文件里 grep。故按文件/上下文自动编键收进本目录，
 * 键的稳定口径是「模块名.方法名.语义类别.序号」，改名/挪方法时同步迁移。
 *
 * ## 与「机器契约」的边界
 *
 * 不收录：工具名 / 状态值 / 错误码 / 事件键 / 环境变量名 / 模块路径 / 正则。它们不是文案，
 * 是控制流与查询契约；把 `'read_file'` 挪进 JSON 只会让类型收窄与静态检查失效。
 *
 * ## fail-closed
 *
 * 文件缺失、形状不符、键缺失或空串一律抛错——诊断文案可以改，但不能静默变成空字符串
 * （空报错比错报错更难查）。
 */
export class KernelTexts {
  private constructor() {}

  /** 已校验文案表（进程内只读一次）。 */
  private static data: Readonly<Record<string, string>> | undefined;

  /**
   * 取一条内核文案。
   *
   * @param key 扁平键（`模块.上下文.类别.序号`）。
   * @param values `{name}` 占位符变量（由调用点传入运行时值）。
   * @returns 渲染后的文本。
   * @throws 键缺失/空串时抛出（fail-closed）。
   */
  public static get(key: string, values: Record<string, string> = {}): string {
    const text = KernelTexts.load()[key];
    if (text === undefined || text.trim() === '') {
      throw new Error(BootstrapTexts.get('kernelTexts.missingKey', { key }));
    }
    return TextCatalog.replace(text, values);
  }

  /** 读取并校验整表（形状：扁平键 → 字符串）。 */
  public static load(): Readonly<Record<string, string>> {
    if (KernelTexts.data !== undefined) {
      return KernelTexts.data;
    }
    const raw = TextCatalog.load(
      'kernel-texts',
      Shape.recordOf(Shape.isString),
      BootstrapTexts.get('kernelTexts.shapeHint'),
    );
    KernelTexts.data = raw;
    return raw;
  }
}
