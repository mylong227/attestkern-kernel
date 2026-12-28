import { z } from 'zod';

const flag = z.boolean({ error: '必须是布尔值' }).optional();
const budget = z.int({ error: '必须是正整数' }).positive('必须是正整数').optional();
const threshold = z.number({ error: '必须是非负数值' }).nonnegative('必须是非负数值').optional();
const text = z.string({ error: '必须是非空字符串' }).regex(/\S/u, '必须是非空字符串').optional();

// 零奖励和零增益均有含义。是否自动执行与是否启用分开判断，缺省留给运行时。
export const evolutionRlvrSchema = z.strictObject({
  enabled: flag,
  maxCandidates: budget,
  samplesPerPrompt: budget,
  minReward: threshold,
  verifyCommand: text,
  verifyCodeFileExtension: text,
  minGain: threshold,
  autoRun: flag,
  kernel: flag,
  ledgerDir: text,
  archiveMaxPerBucket: budget,
}, { error: '应为对象' }).readonly();
