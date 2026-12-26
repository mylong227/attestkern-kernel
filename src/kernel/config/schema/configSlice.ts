import { z } from 'zod';
import { AttestError, ErrorCode } from '../../../contracts/errors/attestError.ts';

/**
 * 配置切片（阶段 1）：一个 B 类配置域的唯一来源。
 *
 * 一个切片把 schema（zod）、默认值、env/file 覆盖映射、所有者与消费者收在一处：
 * 类型由 schema 推导（z.infer），不再手写第二份接口；默认值只在 schema 定义一次；
 * 解析是纯计算（输入快照 → 已解析值或抛错），不碰 I/O、环境、时钟——env 快照由
 * 组合根在启动时注入，运行时层不读环境。
 *
 * 设计约束（ADR-002 / AGENTS.md §4）：
 * - 放启动配置层，用 zod（不引入第三套引擎），不放 foundation；
 * - 同一字段过渡期只有一个校验 owner：已迁字段由本切片解析，未迁字段走 legacy projection；
 * - 未知键、非法类型、越界、跨字段冲突一律 fail-closed（strictObject + refine）。
 */
export class ConfigSlice<TSchema extends z.ZodType, TFileKey extends string = string> {
  /**
   * @param id 切片标识（如 `modelAccess`，唯一）。
   * @param owner 所有者模块（消费该切片真实配置的应用服务/模块）。
   * @param schema zod schema（strictObject，含默认值与 refine）。
   * @param envKeys 该切片可接受的 ATTESTKERN_* 环境键（仅声明，读取在组合根）。
   * @param fileKeys 该切片覆盖的文件配置键路径（用于审计与文档）。
   * @param inputPrefix 启动报错的字段前缀。混合来源的切片可保留宿主已有的输入路径。
   */
  public constructor(
    public readonly id: string,
    public readonly owner: string,
    public readonly schema: TSchema,
    public readonly envKeys: ReadonlyArray<string>,
    public readonly fileKeys: ReadonlyArray<TFileKey>,
    private readonly inputPrefix = envKeys.length === 0 && fileKeys.length === 0 ? 'config.' : '',
  ) {}

  /**
   * 解析输入快照为已解析配置（唯一解析入口）。
   * @param raw 启动层合并后的输入（env 覆盖 + 文件值 + 程序参数，已按优先级合成）。
   * @returns 已校验、已填默认、跨字段已确认的窄类型值。
   * @throws z.ZodError 未知键/类型/范围/跨字段非法（fail-closed）。
   */
  public parse(raw: unknown): z.infer<TSchema> {
    return this.schema.parse(raw);
  }

  /** 启动装配使用统一错误码，只报告路径，避免重复解析或输出原始配置。 */
  public parseConfig(raw: unknown): z.infer<TSchema> {
    const result = this.schema.safeParse(raw);
    if (result.success) return result.data;
    const paths = result.error.issues.map((issue) => issue.path.length === 0 ? '<root>' : this.inputPrefix + issue.path.join('.'));
    throw new AttestError(ErrorCode.CONFIG_ERROR, `配置切片 ${this.id} 解析失败，字段 ${paths.join(', ')}`);
  }

  /**
   * 安全解析（不抛错，供诊断/预检使用；不替代 parse 的 fail-closed 路径）。
   * @param raw 输入快照。
   * @returns 已解析值；失败返回 undefined（组合根据此 fail-closed）。
   */
  public tryParse(raw: unknown): z.infer<TSchema> | undefined {
    const result = this.schema.safeParse(raw);
    return result.success ? result.data : undefined;
  }

  /**
   * 解析失败的字段路径列表（供组合根构造机读错误；成功返回空数组）。
   * @param raw 输入快照。
   * @returns 失败字段路径（如 `maxDelayMs`）。
   */
  public issuePaths(raw: unknown): ReadonlyArray<string> {
    const result = this.schema.safeParse(raw);
    return result.success
      ? []
      : result.error.issues.map((issue) => issue.path.join('.') || '<root>');
  }
}
