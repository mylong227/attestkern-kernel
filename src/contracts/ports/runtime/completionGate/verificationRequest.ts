/** 宿主明确选择的预览及工作区版本。不能从模型参数传入命令或工作目录。 */
export interface VerificationRequest {
  readonly paths: readonly string[];
  readonly planId: string;
  readonly revision: string;
  /** 一旦要求可复现环境，受信宿主须在每个检查前后给出相同的非秘密环境版本摘要。 */
  readonly environment?: {
    readonly required: true;
    readonly currentId: () => string | undefined;
  };
}
