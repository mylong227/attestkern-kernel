/** Compatibility facade preserving the public configuration error constructor and validators. */
import { ConfigError as ConfigErrorBase } from "./configError/configError.ts";
import { ConfigValidation } from "./configError/configValidation.ts";

export const ConfigError = Object.assign(ConfigErrorBase, {
  validateMcpServers: ConfigValidation.validateMcpServers,
  validateWorkspaces: ConfigValidation.validateWorkspaces,
  validateModelRouter: ConfigValidation.validateModelRouter,
  validateProviderKeys: ConfigValidation.validateProviderKeys,
  validateSandboxEscalation: ConfigValidation.validateSandboxEscalation,
  validateSkills: ConfigValidation.validateSkills,
  knownConfigKeys: ConfigValidation.knownConfigKeys,
  normalizeConfig: ConfigValidation.normalizeConfig,
  normalizeSkillEntries: ConfigValidation.normalizeSkillEntries,
  normalizeSkillPackage: ConfigValidation.normalizeSkillPackage,
  validateConfig: ConfigValidation.validateConfig,
  knownKeys: ConfigValidation.knownKeys,
  readEnvConfig: ConfigValidation.readEnvConfig,
  mergeConfigs: ConfigValidation.mergeConfigs,
  loadBundlePatchLayer: ConfigValidation.loadBundlePatchLayer,
});
export type ConfigError = ConfigErrorBase;
export { ConfigFieldGuard } from "./configError/configFieldGuard.ts";
