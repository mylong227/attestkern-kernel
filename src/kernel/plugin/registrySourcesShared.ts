import { existsSync, readFileSync, readdirSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { get } from 'node:https';
import { RuntimeFlags } from '../core/runtimeFlags.ts';
import { ErrorMessage } from '../util/errorMessage.ts';
import { type PluginManifest } from './manifest.ts';

/**
 * RegistrySourcesShared —— 由本文件原顶层函数归并而来（每个方法对应一个原函数，语义与签名逐字保留）。
 */
export class RegistrySourcesShared {
  /** 远端响应字节上限（fail-closed，可由 `ATTESTKERN_REGISTRY_MAX_RESPONSE_BYTES` 覆盖）：operator 信任的 registry 亦不得借超大响应耗尽内存。 */
  private static readonly MAX_RESPONSE_BYTES = RuntimeFlags.intEnv(
    'ATTESTKERN_REGISTRY_MAX_RESPONSE_BYTES',
    16 * 1024 * 1024,
  );

  /**
   * @beta
   * 用 https GET 拉取 JSON（默认 5s 超时）。
   */
  public static httpsJson(url: string, timeoutMs = 5000): Promise<unknown> {
    return new Promise((resolvePromise, rejectPromise) => {
      const request = get(url, { timeout: timeoutMs }, (response: IncomingMessage) => {
        const status = response.statusCode ?? 0;
        if (status < 200 || status >= 300) {
          response.resume();
          rejectPromise(new Error(`registry 响应异常: ${String(status)}`));
          return;
        }
        const chunks: Buffer[] = [];
        let received = 0;
        response.on('data', (chunk: Buffer) => {
          received += chunk.length;
          if (received > RegistrySourcesShared.MAX_RESPONSE_BYTES) {
            response.destroy();
            rejectPromise(new Error(`registry 响应过大`));
            return;
          }
          chunks.push(chunk);
        });
        response.on('end', () => {
          try {
            resolvePromise(JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown);
          } catch (error) {
            rejectPromise(
              new Error(`registry 响应非 JSON: ${String(RegistrySourcesShared.textOf(error))}`),
            );
          }
        });
      });
      request.on('timeout', () => request.destroy(new Error(`registry 请求超时`)));
      request.on('error', rejectPromise);
    });
  }

  /**
   * @beta
   * 用 https GET 下载字节。
   */
  public static httpsBuffer(url: string, timeoutMs = 10_000): Promise<Buffer> {
    return new Promise((resolvePromise, rejectPromise) => {
      const request = get(url, { timeout: timeoutMs }, (response: IncomingMessage) => {
        const status = response.statusCode ?? 0;
        if (status < 200 || status >= 300) {
          response.resume();
          rejectPromise(new Error(`下载失败: ${String(url)} (${String(status)})`));
          return;
        }
        const chunks: Buffer[] = [];
        let received = 0;
        response.on('data', (chunk: Buffer) => {
          received += chunk.length;
          if (received > RegistrySourcesShared.MAX_RESPONSE_BYTES) {
            response.destroy();
            rejectPromise(new Error(`下载过大: ${String(url)}`));
            return;
          }
          chunks.push(chunk);
        });
        response.on('end', () => resolvePromise(Buffer.concat(chunks)));
      });
      request.on('timeout', () => request.destroy(new Error(`下载超时: ${String(url)}`)));
      request.on('error', rejectPromise);
    });
  }

  /** 读取并解析清单文件（源实现共享）。 */
  public static readManifest(path: string): PluginManifest {
    return JSON.parse(readFileSync(path, 'utf8')) as PluginManifest;
  }

  /** 安全列目录（不存在返回空）。 */
  public static safeReaddir(dir: string): string[] {
    return existsSync(dir) ? readdirSync(dir) : [];
  }

  /** 错误文本。 */
  public static textOf(error: unknown): string {
    return ErrorMessage.of(error);
  }
}
export type { RegistrySource } from "./registrySourcesShared/registrySource.ts";
export type { RemoteDownloader } from "./registrySourcesShared/remoteDownloader.ts";
export type { RemoteFetcher } from "./registrySourcesShared/remoteFetcher.ts";

/**
 * 默认远程 registry 索引地址（R18，PLAN-2026-11-M E8）：**恒空串 = 缺省仅本地源**。
 *
 * 占位域名（registry.attestkern.dev）不可达，缺省构造 RemoteHttpSource 必然打死地址
 * 再优雅降级——改为缺省不装配远程源；真索引由显式 `registryUrl` 选项或
 * `ATTESTKERN_REGISTRY_URL`（ENV 登记名）启用。 */
export const DEFAULT_REGISTRY_URL = '';
