import { BrowserActTool } from '../../adapters/tool/browser/browserActTool.ts';
import { BrowserScreenshotTool } from '../../adapters/tool/browser/browserScreenshotTool.ts';
import { WebFetchTool } from '../../adapters/tool/web/webFetchTool.ts';
import { WebSearchProviders } from '../../adapters/tool/web/webSearchProviders/webSearchProviders.ts';
import type { SubagentPortSeed } from '../../../contracts/ports/config/subagentPortSeed.ts';
import type { ResolvedRuntimeLimits } from '../../../contracts/ports/config/runtimeLimits/resolvedRuntimeLimits.ts';
import type { ToolPackage } from '../../adapters/tool/toolPackage.ts';
import { ToolPackageInstaller } from '../../adapters/tool/toolPackageInstaller.ts';

/** 搜索仅在启动时配置了提供方时注册。浏览器和抓取沿用同一份出站约束。 */
export class NetworkTools {
  public static contribute(
    seed: Pick<SubagentPortSeed, 'workspaceRoot' | 'ssrf' | 'startup'>,
    limits: ResolvedRuntimeLimits,
  ): ToolPackage {
    const browser = { limits: limits.browser, ssrf: seed.ssrf };
    const search = WebSearchProviders.fromEnv(seed.startup?.envSnapshot);
    return {
      id: 'network',
      install: registry => ToolPackageInstaller.register(registry,
        new WebFetchTool({ limits: limits.tools, ssrf: seed.ssrf }),
        ...(search === undefined ? [] : [search]),
        new BrowserScreenshotTool(seed.workspaceRoot, browser),
        new BrowserActTool(browser),
      ),
    };
  }
}
