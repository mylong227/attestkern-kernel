import { z } from 'zod';
import { capabilitySchema } from '../capabilityConfigValidator.ts';
import { pluginSchema } from '../pluginConfigValidator.ts';
import { ConfigSlice } from '../schema/configSlice.ts';
import { evolutionRlvrSchema } from '../evolutionRlvrSchema.ts';

const schema = z.strictObject({
  plugin: pluginSchema.optional(),
  evolutionRlvr: evolutionRlvrSchema.optional(),
  capability: capabilitySchema.optional(),
});

export const extensionSettingsSlice = new ConfigSlice(
  'extensionSettings', 'extensions-autonomy', schema, [], ['plugin', 'evolutionRlvr', 'capability'], 'config.',
);
