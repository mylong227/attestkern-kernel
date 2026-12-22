import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { MutationSite } from '../../../contracts/ports/eval/mutationSite.ts';
import type { MutationGateReport } from '../../../contracts/ports/eval/mutationGateReport.ts';

/** 每个检查实例从同一个来源读取源码与守卫测试。 */
export class MutationSiteReader {
  private readonly read: (path: string) => string | undefined;

  public constructor(read: MutationSiteReader['read']) {
    this.read = read;
  }

  public check(
    root: string,
    site: MutationSite,
    apply: (source: string, site: MutationSite) => string | undefined,
  ): MutationGateReport['sites'][number] {
    const sourceText = this.read(join(root, site.source)) ?? '';
    const test = this.read(join(root, site.guardTest));
    const tokenFound = sourceText.includes(site.enforcementToken);
    const mutationReady = apply(sourceText, site) !== undefined;
    const testExists = test !== undefined;
    const caseCount = (test?.match(/\b(?:test|it)\s*\(/gu) ?? []).length;
    return {
      invariant: site.invariant,
      tokenFound,
      mutationReady,
      testExists,
      caseCount,
      ok: tokenFound && mutationReady && testExists && caseCount >= site.minCases,
    };
  }
}

export const mutationSiteReader = new MutationSiteReader(
  (path) => existsSync(path) ? readFileSync(path, 'utf8') : undefined,
);
