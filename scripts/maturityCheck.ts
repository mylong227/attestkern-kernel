/**
 * 成熟度证据门禁（m4-maturity-evidence，fail-closed）：
 *
 * 背景（AUDIT §4.5）：切分时证据层断裂——86 处 `@maturityEvidence` 里 81 处指向
 * 不存在的文件，本仓所有 L1+ 主张一度不可核验。M4.9 已逐条处置（40 个上游判据
 * 文件回迁到 tests/unit/ 并全绿；无法在本仓运行的降级为 `@maturity L0-unverified`
 * 并注明原因）。本门禁让「从今往后」机器把关：
 *
 *  1. 每条 `@maturityEvidence <path>` 的路径必须真实存在，且被 vitest 收集
 *     （路径必须以 `.test.ts` 结尾——vitest 的 include 覆盖 tests 下全部用例文件）；
 *  2. `@maturity L1`/`L2`/`L3` 徽章必须携带至少一条 `@maturityEvidence`——
 *     **没有证据的 L1+ 主张是空头支票**（L0 / L0-unverified 豁免）；
 *  3. `L0-unverified` 必须写明恢复路径（含「恢复路径」字样），不允许裸降级。
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { SourceGraph } from './lib/sourceGraph.ts';

const violations = [];
const checked = { evidence: 0, l1plus: 0, unverified: 0 };

const sourceFiles = SourceGraph.walkSources(join(process.cwd(), 'src'));
if (sourceFiles.length === 0) {
  console.error('maturity:check 失败 —— src 下没有可扫描的源文件（路径/遍历回归？）');
  process.exit(1);
}
for (const f of sourceFiles) {
  if (!f.endsWith('.ts') || f.endsWith('.d.ts')) continue;
  const file = relative(process.cwd(), f).split('\\').join('/');
  const text = readFileSync(f, 'utf8');

  // 1) evidence 路径存在且会被 vitest 收集
  for (const m of text.matchAll(/@maturityEvidence\s+(\S+)/g)) {
    checked.evidence += 1;
    const ref = m[1];
    if (!existsSync(join(process.cwd(), ref))) {
      violations.push(`${file}: @maturityEvidence 指向不存在的文件 -> ${ref}`);
      continue;
    }
    if (!/\.test\.ts$/.test(ref)) {
      violations.push(`${file}: @maturityEvidence 必须指向 vitest 收集的 *.test.ts -> ${ref}`);
    }
  }

  // 2) L1+ 必须有证据
  const hasEvidence = /@maturityEvidence\s/.test(text);
  const l1plus = /@maturity\s+L[123]\b/.exec(text);
  if (l1plus) {
    checked.l1plus += 1;
    if (!hasEvidence) {
      violations.push(
        `${file}: 声明 @maturity ${l1plus[1]} 但没有任何 @maturityEvidence——没有证据的主张必须降级`,
      );
    }
  }

  // 3) unverified 必须写恢复路径
  if (/@maturity\s+L0-unverified/.test(text)) {
    checked.unverified += 1;
    if (!text.includes('恢复路径')) {
      violations.push(`${file}: @maturity L0-unverified 必须注明恢复路径（怎么才能升回 L1）`);
    }
  }
}

if (violations.length > 0) {
  console.error(`maturity:check 失败 —— ${String(violations.length)} 处违规：`);
  for (const v of violations) console.error(`  - ${v}`);
  process.exit(1);
}
console.log(
  `maturity:check OK —— ${String(checked.evidence)} 条证据全部存在且可被 vitest 收集 / ` +
    `${String(checked.l1plus)} 个 L1+ 徽章全部带证据 / ${String(checked.unverified)} 个 L0-unverified 全部注明恢复路径`,
);
