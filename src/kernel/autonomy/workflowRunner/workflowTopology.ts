import type { WorkflowStep } from '../../../contracts/ports/autonomy/workflowStep.ts';
import { WorkflowCycleError } from '../workflowCycleError.ts';

/** 工作流 DAG 拓扑分层（Kahn 算法）；重复 id、悬空依赖或环均 fail-closed。 */
export class WorkflowTopology {
  /**
   * @beta
   * 拓扑分层（Kahn 算法）：返回按依赖顺序排列的层级（同层步骤互不依赖，可并发）。
   * 存在环时抛 {@link WorkflowCycleError}（fail-closed，不偷偷按错误顺序跑）。
   */
  public static computeLevels(steps: readonly WorkflowStep[]): readonly (readonly string[])[] {
    const byId = new Map(steps.map((step) => [step.id, step]));
    if (new Set(steps.map((step) => step.id)).size !== steps.length) {
      const seen = new Set<string>();
      const dupes = new Set<string>();
      for (const step of steps) {
        if (seen.has(step.id)) dupes.add(step.id);
        seen.add(step.id);
      }
      throw new WorkflowCycleError(`步骤 id 重复：${String([...dupes].join(`、`))}`);
    }
    const indegree = new Map<string, number>();
    const dependents = new Map<string, string[]>();
    for (const step of steps) {
      indegree.set(step.id, step.dependsOn?.length ?? 0);
      for (const dep of step.dependsOn ?? []) {
        if (!byId.has(dep)) {
          throw new WorkflowCycleError(
            `步骤「${String(step.id)}」依赖不存在的步骤「${String(dep)}」（可用步骤：${String([...byId.keys()].join(`、`))}）`,
          );
        }
        dependents.set(dep, [...(dependents.get(dep) ?? []), step.id]);
      }
    }
    const levels: string[][] = [];
    let current = steps
      .filter((step) => (step.dependsOn?.length ?? 0) === 0)
      .map((step) => step.id);
    // 种子层（无依赖的起点）同样计入已访问，否则会漏算导致误判成环。
    const visited = new Set<string>(current);
    while (current.length > 0) {
      levels.push(current);
      const next: string[] = [];
      for (const id of current) {
        for (const dependent of dependents.get(id) ?? []) {
          const remaining = (indegree.get(dependent) ?? 0) - 1;
          indegree.set(dependent, remaining);
          if (remaining === 0 && !visited.has(dependent)) {
            visited.add(dependent);
            next.push(dependent);
          }
        }
      }
      current = next;
    }
    if (visited.size !== steps.length) {
      const stuck = steps.filter((step) => !visited.has(step.id)).map((step) => step.id);
      throw new WorkflowCycleError(
        `依赖成环，无法排序的步骤：${String(stuck.join(`、`))}（请检查这些步骤之间的 dependsOn）`,
      );
    }
    return levels;
  }
}
