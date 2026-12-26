import { z } from 'zod';
import { calibratedAutonomySchema } from '../calibratedAutonomyConfigValidator.ts';
import { capFlowSchema } from '../capflowConfigValidator.ts';
import { permissionSchema } from '../permissionConfigValidator.ts';
import { rbacSchema } from '../rbacConfigValidator.ts';
import { ssrfPolicySchema } from '../ssrfPolicyValidator.ts';
import { ConfigSlice } from '../schema/configSlice.ts';

// 文件与 SDK 共享段规则。缺省段不注入空对象，以免改变策略是否启用的判断。
const schema = z.strictObject({
  permission: permissionSchema.optional(),
  rbac: rbacSchema.optional(),
  calibratedAutonomy: calibratedAutonomySchema.optional(),
  capflow: capFlowSchema.optional(),
  ssrfPolicy: ssrfPolicySchema.optional(),
});

export const accessPolicySlice = new ConfigSlice(
  'accessPolicy', 'policy-safety', schema, [], ['permission', 'rbac', 'calibratedAutonomy', 'capflow', 'ssrfPolicy'], 'config.',
);
