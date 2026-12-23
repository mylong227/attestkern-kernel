/**
 * Profile 加载器（#G6，profile 覆盖；A2 起支持 extends 继承）。
 *
 * profile 是一份可覆盖项目默认配置的分层文件，用于「同一项目、不同运行场景」：
 * 例如 `dev`（宽松沙箱 + mock 模型）、`ci`（deny 审批 + 静默事件）、`prod`（严格沙箱）。
 * 查找顺序：项目级 ./profiles/<name>.json → 用户级 ~/.attestkern/profiles/<name>.json。
 *
 * 继承（A2）：profile 内 `extends: "<parent>"` 表示以**同目录**的 `<parent>.json` 为父，
 * 未声明字段继承父值（子覆盖父）。防环依赖「已访问」集合，环 / 过深一律 fail-closed 抛错。
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { AttestHome } from '../util/api/home.ts';
import type { FileConfig } from '../../contracts/ports/config/fileConfig.ts';
import { ConfigError } from './configError.ts';
import { TextBom } from '../../foundation/textBom.ts';

/** 继承链最大深度（防深层 / 环形 extends 造成的无限递归）。 */
const MAX_EXTENDS_DEPTH = 8;

/** Profile 文件加载器。 */
export class ProfileLoader {
  /**
   * 在项目级与用户级 profiles 目录中查找名为 name 的 profile 文件。
   *
   * 2026-11-11 审计 P2：用户级目录必须跟随调用方注入的 `userHome`（测试/隔离实例用它把
   * 用户层钉在临时目录）。旧实现硬读 `AttestHome.dir()`，于是 `attestkern.json` 层用注入
   * home、profile 层读真实 home ⇒ 隔离实例被机器级 profile 静默污染。
   * @param projectDir 项目根目录。
   * @param name profile 名。
   * @param userHome 用户级根目录（缺省取 `AttestHome.dir()`）。
   * @returns 命中的 profile 文件绝对路径；找不到为 undefined。
   */
  public find(projectDir: string, name: string, userHome?: string | undefined): string | undefined {
    const candidates = [
      join(projectDir, 'profiles', `${name}.json`),
      join(AttestHome.dir(userHome), 'profiles', `${name}.json`),
    ];
    return candidates.find((candidate) => existsSync(candidate));
  }

  /** 读取并严格校验 profile 文件（未知 key / 枚举越界 / 类型错误一律 fail-closed 抛错），解析 extends 继承链后返回合并结果。 */
  public load(filePath: string): FileConfig {
    return this.loadWithChain(filePath, new Set([resolve(filePath)]));
  }

  /**
   * 递归加载 profile 及其父链（子覆盖父）。
   * @param filePath 当前 profile 文件路径。
   * @param visited 已访问文件绝对路径集合（用于防环）。
   * @returns 合并后的配置（含本层）。
   */
  private loadWithChain(filePath: string, visited: Set<string>): FileConfig {
    const current = this.readJson(filePath);
    const parentName = current.extends;
    if (parentName === undefined) {
      return current;
    }
    if (visited.size >= MAX_EXTENDS_DEPTH) {
      throw new ConfigError(`profile 继承链过深（上限 ${String(MAX_EXTENDS_DEPTH)} 层）: ${String(filePath)}`);
    }
    const parentPath = join(dirname(filePath), `${parentName}.json`);
    if (!existsSync(parentPath)) {
      throw new ConfigError(
        `profile ${String(filePath)} 继承的父 profile "${String(parentName)}" 未找到（期望 ${String(parentPath)}）`,
      );
    }
    const parentKey = resolve(parentPath);
    if (visited.has(parentKey)) {
      throw new ConfigError(`profile 继承存在环: ${String(filePath)} → ${String(parentPath)}`);
    }
    visited.add(parentKey);
    return ConfigError.mergeConfigs(this.loadWithChain(parentPath, visited), current);
  }

  /**
   * 读取单个 profile 文件并严格归一化。
   * @param filePath profile 文件路径。
   * @returns 归一化后的配置。
   * @throws ConfigError 读取失败 / JSON 非法 / 顶层非对象 / 字段校验失败。
   */
  private readJson(filePath: string): FileConfig {
    let raw: string;
    try {
      raw = TextBom.strip(readFileSync(filePath, 'utf8'));
    } catch (err) {
      throw new ConfigError(`无法读取 profile 文件 ${String(filePath)}: ${String((err as Error).message)}`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw new ConfigError(`profile 文件 ${String(filePath)} 不是合法 JSON: ${String((err as Error).message)}`);
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new ConfigError(`profile 文件 ${String(filePath)} 顶层应为对象`);
    }
    return ConfigError.normalizeConfig(parsed as Record<string, unknown>);
  }
}

/** 默认实例（无状态、可并发复用，调用点以 `profileLoader.xxx` 零构造复用）。 */
export const profileLoader = new ProfileLoader();
