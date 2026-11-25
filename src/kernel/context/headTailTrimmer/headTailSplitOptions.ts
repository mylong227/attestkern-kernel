
/**
 * 头尾整形共享类（M95 从 `ContextShapers` 收敛抽出）：
 * 保留头部 + 尾部、中段替换为占位符的**确定性**切分——同输入恒同输出，
 * 跨步不回滚（改字节就会打断前缀缓存，见 ContextShapers 的实测纪律）。
 *
 * 为什么抽出来（第二份手写即收敛）：`ContextShapers`（构建期裁剪）与
 * `CompactionComposer`（M95 预算内 tail 整形）是同一「保头保尾去中段」逻辑的两处使用，
 * 比例参数化（消息 60/30、工具结果 70/20）后合一；包装文案（HarnessTexts 键）由调用方
 * 决定，本类只做纯切分。
 */
/** 头尾切分选项：上限 + 头/尾保留比例（占 maxChars 的份额）。 */
export interface HeadTailSplitOptions {
  /** 单条内容超过该字符数才切分。 */
  readonly maxChars: number;
  /** 头部保留字符数 = maxChars × 该比例（0–1 开区间）。 */
  readonly headRatio: number;
  /** 尾部保留字符数 = maxChars × 该比例。 */
  readonly tailRatio: number;
}
