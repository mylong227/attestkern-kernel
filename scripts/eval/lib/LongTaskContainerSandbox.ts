import { ContainerSandbox } from '../../../src/kernel/adapters/sandbox/containerSandbox.ts';

/** Shared agent/grader identity: cap-drop ALL cannot read another UID's private files. */
export class LongTaskContainerSandbox {
  public static readonly image = 'node:22-bookworm';
  private constructor() {}
  public static create(workspaceRoot: string, readOnlyFiles?: ReadonlyMap<string, string>): ContainerSandbox {
    const uid = process.getuid?.();
    const gid = process.getgid?.();
    return new ContainerSandbox({ workspaceRoot, image: LongTaskContainerSandbox.image, readOnlyFiles,
      user: uid === undefined || gid === undefined ? undefined : String(uid) + ':' + String(gid) });
  }
}
