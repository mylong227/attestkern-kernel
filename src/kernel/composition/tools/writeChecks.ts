import type { LspPort } from '../../../contracts/ports/tool/lsp/lspPort.ts';
import type { ToolPort } from '../../../contracts/ports/tool/tool/toolPort.ts';
import { FailureReflectionStore } from '../../adapters/memory/failureReflectionStore.ts';
import { ProcessRewardStore } from '../../adapters/memory/processRewardStore.ts';
import { WorkspaceRevision } from '../../adapters/workspace/workspaceRevision.ts';
import { WorkflowMemoryStore } from '../../adapters/memory/workflowMemoryStore.ts';
import { PatchCandidatesTool } from '../../adapters/tool/fs/patchCandidatesTool.ts';
import { LspCodeActionTool } from '../../adapters/tool/lsp/lspCodeActionTool.ts';
import { LspDiagnosticsTool } from '../../adapters/tool/lsp/lspDiagnosticsTool.ts';
import { LspDocumentSymbolsTool } from '../../adapters/tool/lsp/lspDocumentSymbolsTool.ts';
import { LspFindReferencesTool } from '../../adapters/tool/lsp/lspFindReferencesTool.ts';
import { LspGoToDefinitionTool } from '../../adapters/tool/lsp/lspGoToDefinitionTool.ts';
import { LspHoverTool } from '../../adapters/tool/lsp/lspHoverTool.ts';
import { LspStatusTool } from '../../adapters/tool/lsp/lspStatusTool.ts';
import { LspWorkspaceSymbolsTool } from '../../adapters/tool/lsp/lspWorkspaceSymbolsTool.ts';
import { WorkflowMemoryTool } from '../../adapters/tool/memory/workflowMemoryTool.ts';
import { MutationTargets } from '../../adapters/tool/verify/mutationTargets.ts';
import { PostWriteDiagnosticsPort } from '../../adapters/tool/verify/postWriteDiagnosticsPort.ts';
import { SelfVerifyingToolPort } from '../../adapters/tool/verify/selfVerifyingToolPort.ts';
import { SelfVerifyPolicy } from '../../adapters/tool/verify/selfVerifyPolicy.ts';
import { SelfChecklist } from '../../core/selfChecklist.ts';
import type { SelfVerifyWiring } from '../../adapters/tool/verify/selfVerifyingToolPort/selfVerifyWiring.ts';
import type { ToolPackage } from '../../adapters/tool/toolPackage.ts';
import { ToolPackageInstaller } from '../../adapters/tool/toolPackageInstaller.ts';

/** 写后诊断和自验共享文件目标判定。各包同时提供自己的工具及装饰器。 */
export class WriteChecks {
  public static language(lsp: LspPort, workspaceRoot: string): ToolPackage {
    return {
      id: 'language',
      install: registry => {
        ToolPackageInstaller.register(registry,
          new LspGoToDefinitionTool(lsp),
          new LspFindReferencesTool(lsp),
          new LspHoverTool(lsp),
          new LspStatusTool(lsp),
        );
        if (lsp.diagnostics !== undefined) ToolPackageInstaller.register(registry, new LspDiagnosticsTool(lsp));
        if (lsp.symbols !== undefined) ToolPackageInstaller.register(registry, new LspDocumentSymbolsTool(lsp));
        if (lsp.codeActions !== undefined) ToolPackageInstaller.register(registry, new LspCodeActionTool(lsp));
        if (lsp.workspaceSymbols !== undefined) ToolPackageInstaller.register(registry, new LspWorkspaceSymbolsTool(lsp));
      },
      decorate: inner => WriteChecks.withPostWriteDiagnostics(inner, lsp, workspaceRoot),
    };
  }

  public static verification(
    workspaceRoot: string,
    options: Pick<SelfVerifyWiring, 'configuredCommand' | 'policy' | 'runner' | 'budget' | 'verdictPredictor' | 'verdictMode' | 'verdictTrace'>,
  ): ToolPackage {
    return {
      id: 'verification',
      install: registry => ToolPackageInstaller.register(registry,
        new PatchCandidatesTool(workspaceRoot, {
          decisionEngine: options.verdictPredictor,
          policy: options.policy,
          runner: options.runner,
          staging: true,
        }),
        new WorkflowMemoryTool(new WorkflowMemoryStore(workspaceRoot)),
      ),
      decorate: inner => WriteChecks.withSelfVerify(inner, workspaceRoot, options),
    };
  }

  public static withSelfVerify(
    inner: ToolPort,
    workspaceRoot: string,
    options: Pick<SelfVerifyWiring, 'configuredCommand' | 'policy' | 'runner' | 'budget' | 'verdictPredictor' | 'verdictMode' | 'verdictTrace'>,
  ): ToolPort {
    const revision = new WorkspaceRevision(options.policy.timeoutMs);
    return new SelfVerifyingToolPort(inner, {
      ...options,
      workspaceRoot,
      observeRevision: (root, signal) => revision.observe(root, signal),
      shouldVerify: WriteChecks.shouldCheck,
      reflections: new FailureReflectionStore(workspaceRoot),
      processRewards: new ProcessRewardStore(workspaceRoot),
      probeFakeCompletion: async (toolName, args) => {
        const content = MutationTargets.addedText(toolName, args);
        if (content === undefined) {
          return undefined;
        }
        const targets = MutationTargets.of(toolName, args);
        const verdict = await new SelfChecklist().noPlaceholders(content).evaluate();
        return verdict.passed
          ? undefined
          : `产物 ${String(targets.join(`、`))} 含未完成标记（${String(verdict.failures.join(', '))}）`;
      },
    });
  }

  public static withPostWriteDiagnostics(
    inner: ToolPort,
    lsp: LspPort,
    workspaceRoot: string,
  ): ToolPort {
    const diagnose = lsp.diagnostics;
    if (diagnose === undefined) {
      return inner;
    }
    return new PostWriteDiagnosticsPort(inner, {
      workspaceRoot,
      diagnostics: (file) => diagnose.call(lsp, file),
      shouldCheck: WriteChecks.shouldCheck,
    });
  }

  private static shouldCheck(toolName: string, args: Readonly<Record<string, unknown>>): boolean {
    return MutationTargets.of(toolName, args).some(path => SelfVerifyPolicy.isVerifiableTarget(path));
  }
}
