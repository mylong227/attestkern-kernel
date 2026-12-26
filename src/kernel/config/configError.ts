import { McpServerConfigValidator } from './mcpServerConfigValidator.ts';
/** Compatibility facade preserving the public configuration error constructor and validators. */
import { ConfigError as ConfigErrorBase } from "../../contracts/errors/configError.ts";
import { ConfigValidation } from "./configError/configValidation.ts";
import { KernelEnv } from "./kernelEnv.ts";
import { BundlePatchLoader } from "./bundlePatchLoader.ts";
import { FilesystemBundlePatchReader } from "./filesystemBundlePatchReader.ts";

/** 组合根门面持有的 bundle 补丁加载器（组合根 new 具体 I/O 实现，符合 §1.6 例外）。 */
const bundlePatchLoader = new BundlePatchLoader(new FilesystemBundlePatchReader());

export const ConfigError = Object.assign(ConfigErrorBase, {
  validateMcpServers: McpServerConfigValidator.validate,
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
  readEnvConfig: () => ConfigValidation.readEnvConfig(KernelEnv.current()),
  mergeConfigs: ConfigValidation.mergeConfigs,
  loadBundlePatchLayer: (workspaceDir: string) => bundlePatchLoader.load(workspaceDir),
});
export type ConfigError = ConfigErrorBase;
export { ConfigFieldGuard } from "./configError/configFieldGuard.ts";
