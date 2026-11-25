
/**
 * 档位计算结论。
 *
 * **为什么必须用判别式，而不是「成功给档位、失败给字符串」**：档位本身就是字符串
 * （`TrustTier` / `IsolationLevel` 都是字符串联合），于是 `typeof x === 'string'` 判不出错误——
 * 本片开发期真实踩到：合法档位 `'external'` 被当成拒绝原因，安装报告直接吐出 `rejectedReason: "external"`。
 * 判据当场变红，这条注释就是留给下一个人的。
 */
export type TierOutcome<T extends string> =
  | { readonly ok: true; readonly tier: T }
  | { readonly ok: false; readonly reason: string };
