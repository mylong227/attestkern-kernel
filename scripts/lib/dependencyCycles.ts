import assert from 'node:assert/strict';

/** 文件图和模块图共用 Tarjan 算法。调用方在聚合前去掉模块内部边。 */
export class DependencyCycles {
  public static components(edges: ReadonlyMap<string, ReadonlySet<string>>): string[][] {
    let index = 0;
    const stack: string[] = [];
    const onStack = new Set<string>();
    const indices = new Map<string, number>();
    const lows = new Map<string, number>();
    const cycles: string[][] = [];
    const read = (map: ReadonlyMap<string, number>, node: string): number => {
      const value = map.get(node);
      assert.ok(value !== undefined, `Tarjan 节点未初始化 ${node}`);
      return value;
    };
    const indexOf = (node: string): number => read(indices, node);
    const lowOf = (node: string): number => read(lows, node);
    const strongConnect = (node: string): void => {
      indices.set(node, index);
      lows.set(node, index);
      index += 1;
      stack.push(node);
      onStack.add(node);
      for (const next of edges.get(node) ?? []) {
        if (!indices.has(next)) {
          strongConnect(next);
          lows.set(node, Math.min(lowOf(node), lowOf(next)));
        } else if (onStack.has(next)) {
          lows.set(node, Math.min(lowOf(node), indexOf(next)));
        }
      }
      if (lows.get(node) === indices.get(node)) {
        const component: string[] = [];
        let current: string | undefined;
        do {
          current = stack.pop();
          assert.ok(current !== undefined, 'Tarjan 栈下溢');
          onStack.delete(current);
          component.push(current);
        } while (current !== node);
        if (component.length > 1 || edges.get(node)?.has(node)) cycles.push(component);
      }
    };
    for (const file of edges.keys()) if (!indices.has(file)) strongConnect(file);
    return cycles;
  }
}
