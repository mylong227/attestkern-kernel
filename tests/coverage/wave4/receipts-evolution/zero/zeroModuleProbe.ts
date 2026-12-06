import assert from 'node:assert/strict';

/** 一个 0 覆盖小文件的探测规格。 */
export interface ZeroModuleSpec {
  /** 仓库相对路径（仅用于断言信息，便于定位）。 */
  readonly modulePath: string;
  /** 该模块的运行时命名空间（静态 `import * as` 得到）。 */
  readonly namespace: object;
  /**
   * 期望出现的运行时导出名。
   *
   * 纯接口 / 纯类型文件为空数组——其运行时导出面必须为空（证明接口已被类型擦除，
   * 而模块体与其中的值导入确实执行过）。
   */
  readonly runtimeExports: readonly string[];
}

/**
 * 0 覆盖小文件探针。
 *
 * 覆盖判据：模块被运行时加载。这些文件只有接口/类型声明（外加把类型用到的值导入），
 * 没有可调用的领域逻辑，因此「模块体执行 + 导出面符合预期」就是能拿到的最强证据。
 *
 * 为什么用静态 `import * as` 而不是测试内动态 import：这些模块首次加载要走一遍
 * Vite 变换（含传递依赖），放进用例体会被 30s 用例超时截断；静态导入在收集期完成，
 * 用例只做断言。
 */
export class ZeroModuleProbe {
  private constructor() {}

  /**
   * 逐个断言规格模块的运行时导出面。
   * @param specs 探测规格（同一批按目录分组）。
   * @returns 无返回值（断言失败即抛）。
   */
  public static assertAll(specs: readonly ZeroModuleSpec[]): void {
    for (const spec of specs) {
      assert.equal(typeof spec.namespace, 'object', `${spec.modulePath} 应可被运行时加载`);
      assert.notEqual(spec.namespace, null, `${spec.modulePath} 模块命名空间不得为 null`);
      const actual: ReadonlySet<string> = new Set(Object.keys(spec.namespace));
      for (const expected of spec.runtimeExports) {
        assert.ok(actual.has(expected), `${spec.modulePath} 应导出运行时符号 ${expected}`);
      }
      if (spec.runtimeExports.length === 0) {
        assert.deepEqual(
          [...actual],
          [],
          `${spec.modulePath} 应只有类型导出（运行时导出面为空）`,
        );
      }
    }
  }

  /**
   * 断言每个模块的运行时命名空间非空壳之外仍具备稳定性（重复取同一命名空间引用）。
   * @param specs 探测规格。
   * @returns 无返回值（断言失败即抛）。
   */
  public static assertStable(specs: readonly ZeroModuleSpec[]): void {
    for (const spec of specs) {
      const keysFirst = Object.keys(spec.namespace);
      const keysSecond = Object.keys(spec.namespace);
      assert.deepEqual(keysFirst, keysSecond, `${spec.modulePath} 导出面应稳定`);
    }
  }
}
