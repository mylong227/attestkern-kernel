
/** 容器沙箱选项（全部可注入，便于跨平台/无 Docker 环境确定性单测）。 */
export interface ContainerSandboxOptions {
  /** 工作区根目录：唯一挂载进容器、且唯一允许读写的工作区。 */
  readonly workspaceRoot: string;
  /** 容器镜像（缺省取 `ATTESTKERN_CONTAINER_IMAGE`，再缺省 `node:22-alpine`）。 */
  readonly image?: string | undefined;
  /** Numeric UID[:GID] for bind-mounted private files; HOME uses container scratch space. */
  readonly user?: string | undefined;
  /** 容器运行时二进制（缺省按 `ATTESTKERN_CONTAINER_BIN` → `docker` → `podman` 的顺序解析）。 */
  readonly dockerBin?: string | undefined;
  /** 可用性覆写（测试注入；缺省用 `dockerBin version --format {{.Server.Version}}` 探测）。 */
  readonly available?: boolean | undefined;
  /** 内存上限（docker `--memory` 语法，缺省 `512m`）。 */
  readonly memory?: string | undefined;
  /** 进程数上限（docker `--pids-limit`，缺省 256；须为正整数）。 */
  readonly pidsLimit?: number | undefined;
  /** 网络模式（缺省 `none` = 断网；显式改成 `bridge` 等即由调用方承担网络风险）。 */
  readonly network?: string | undefined;
  /** Trusted host files mounted outside the writable workspace. */
  readonly readOnlyFiles?: ReadonlyMap<string, string> | undefined;
}
