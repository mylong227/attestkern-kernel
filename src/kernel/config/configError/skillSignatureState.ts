/**
 * 技能包签名状态（R4/p09-5）：机器可读地分开「验过签」与「没验过」。
 *
 * 存在理由：`--skills` 加载签名包时，使用方以为篡改会被发现；把状态收成枚举后，
 * 调用方必须显式处理 `'unverified'`，不能靠「加载成功」默认成已验签。
 */
export type SkillSignatureState = 'verified' | 'unverified';
