import { ContainerSandbox } from '../../../src/kernel/adapters/sandbox/containerSandbox.ts';
import { LongTaskVerify } from '../../../src/kernel/eval/longTaskCatalog/longTaskVerify.ts';
import type { LongTaskSpec } from '../../../src/kernel/eval/longTaskCatalog/longTaskSpec.ts';
import type { LongTaskVerifyResult } from '../../../src/kernel/eval/longTaskCatalog/longTaskVerifyResult.ts';

/** The immutable scorer shared by reference checks and paid model evaluations. */
export class LongTaskContainerVerifier {
  public static readonly image = 'node:22-bookworm';

  public static async run(spec: LongTaskSpec, workspaceRoot: string, verifier: string): Promise<LongTaskVerifyResult> {
    LongTaskContainerVerifier.validate(spec);
    const sandbox = LongTaskContainerVerifier.sandbox(workspaceRoot, verifier);
    const command = sandbox.wrapCommand('node /omni-verify.mjs', workspaceRoot);
    return await LongTaskVerify.run({ ...spec, verifyCommand: command }, workspaceRoot);
  }

  private static validate(spec: LongTaskSpec): void {
    if (spec.verifyCommand.trim() !== 'node verify.mjs') {
      throw new Error('隔离评测需要任务声明 node verify.mjs');
    }
  }

  private static sandbox(workspaceRoot: string, verifier: string): ContainerSandbox {
    const sandbox = new ContainerSandbox({
      workspaceRoot,
      image: LongTaskContainerVerifier.image,
      readOnlyFiles: new Map([[verifier, '/omni-verify.mjs']]),
    });
    if (!sandbox.available()) throw new Error('评分容器不可用');
    return sandbox;
  }
}
