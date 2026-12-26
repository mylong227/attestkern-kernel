import { z } from 'zod';
import { ConfigSlice } from '../schema/configSlice.ts';

// 只有显式开启才允许从工作区发现技能。保留宿主未指定的状态。
const schema = z.strictObject({
  allowWorkspaceSkills: z.boolean().optional(),
});

export const workspaceSkillsSlice = new ConfigSlice('workspaceSkills', 'extensions-autonomy', schema, [], []);
