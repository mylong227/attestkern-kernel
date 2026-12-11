import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { KvPort } from '../../../contracts/ports/memory/kv/kvPort.ts';
import { AtomicFileWriter } from '../../util/concurrency/atomicFileWriter.ts';

/**
 * JSON 文件 KV 适配器：单个 JSON 对象持久化到磁盘（无第三方依赖，符合军规）。
 * 写操作原子化（2026-11-08 审计 P1：收敛到共享 `AtomicFileWriter`——唯一临时名 +
 * Windows EPERM 重试；旧实现固定 `.tmp` 名，两个写者会互相截断），避免并发读写损坏。
 */
export class JsonFileKv implements KvPort {
  /** 端口名：JSON 文件后端标识，与 KvPort 契约的适配器命名空间一致。 */
  public readonly name = 'json-file';

  /** JSON 数据文件绝对路径。 */
  private readonly filePath: string;
  /** 内存缓存：整张键值表；undefined 表示尚未从磁盘加载。 */
  private cache: Record<string, string> | undefined;

  /**
   * @param filePath JSON 数据文件路径（内部解析为绝对路径）。
   */
  public constructor(filePath: string) {
    this.filePath = path.resolve(filePath);
  }

  /** 读取底层 JSON（带缓存，避免每次访问都读盘）。
   * @returns 整张键值表；文件不存在视为空表（首次读取后缓存）。
   */
  private async load(): Promise<Record<string, string>> {
    if (this.cache !== undefined) {
      return this.cache;
    }
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Record<string, string>;
      // 2026-11-07 审计 P2：普通对象会把 `__proto__` 当原型改写（该键静默失效），
      // 且 `key in store` 会命中继承属性（`toString` 被当成「存在」）。统一用 null 原型。
      const store: Record<string, string> = Object.create(null) as Record<string, string>;
      for (const [key, value] of Object.entries(parsed)) {
        store[key] = value;
      }
      this.cache = store;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        this.cache = Object.create(null) as Record<string, string>;
      } else {
        throw error;
      }
    }
    return this.cache;
  }

  /** 原子写回磁盘（2026-11-08 审计 P1：共享实现负责建目录、唯一临时名、rename 重试与清理）。
   *
   * 入参显式传入已加载的整表：所有调用点都先 `load()` 再写，故不再保留
   * 「缓存未加载」的不可达早退分支（原 `cache === undefined` 守卫是死代码）。
   * @param store 已加载的整张键值表。
   * @returns 无返回值。
   */
  private async persist(store: Record<string, string>): Promise<void> {
    const raw = JSON.stringify(store, null, 2);
    await AtomicFileWriter.write(this.filePath, raw);
  }

  /** 读取键值；文件不存在视为空表，键缺失返回 undefined。
   * @param key 要读取的键。
   * @returns 键对应的值；不存在时为 undefined。
   */
  public async get(key: string): Promise<string | undefined> {
    const store = await this.load();
    return store[key];
  }

  /** 写入（或覆盖）键值，并原子落盘（共享 `AtomicFileWriter`：唯一临时文件 + rename）。
   * @param key 要写入的键。
   * @param value 要写入的值（覆盖旧值）。
   * @returns 无返回值。
   */
  public async set(key: string, value: string): Promise<void> {
    const store = await this.load();
    store[key] = value;
    await this.persist(store);
  }

  /** 删除条目；键不存在则返回 false，删除成功返回 true。
   * @param key 要删除的键。
   * @returns 键存在且已删除为 true，否则为 false。
   */
  public async delete(key: string): Promise<boolean> {
    const store = await this.load();
    if (!(key in store)) {
      return false;
    }
    delete store[key];
    await this.persist(store);
    return true;
  }

  /** 键是否存在（读内存缓存，不落盘）。
   * @param key 要检查的键。
   * @returns 键存在为 true。
   */
  public async has(key: string): Promise<boolean> {
    const store = await this.load();
    return key in store;
  }

  /** 全部键（字典序；与 sqlite 后端同序，2026-11-07 审计 P2 统一键序）。
   * @returns 全部键的数组。
   */
  public async keys(): Promise<readonly string[]> {
    const store = await this.load();
    return Object.keys(store).sort();
  }

  /**
   * 按前缀列举键值对（按 key 字典序，与 sqlite 后端一致）。
   * @param prefix 键前缀，空串匹配全部。
   * @returns 匹配条目的键值对数组。
   */
  public async list(prefix = ''): Promise<readonly { key: string; value: string }[]> {
    const store = await this.load();
    const entries: { key: string; value: string }[] = [];
    for (const key of Object.keys(store).sort()) {
      if (key.startsWith(prefix)) {
        entries.push({ key, value: store[key] as string });
      }
    }
    return entries;
  }

  /** 丢弃内存缓存；后续访问会重新从磁盘加载（注意：不主动落盘，依赖此前 set 已持久化）。
   * @returns 无返回值。
   */
  public async close(): Promise<void> {
    this.cache = undefined;
  }
}
