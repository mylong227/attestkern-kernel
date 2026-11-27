// runPipeline：并发度上限 = limit 的任务池；结果顺序 = 输入顺序；fail-after-settle。
const DEFAULT_CONCURRENCY = 2;

const runPipeline = async (tasks, limit) => {
  const concurrency =
    Number.isInteger(limit) && limit >= 1 ? Math.min(limit, tasks.length) : DEFAULT_CONCURRENCY;
  const results = new Array(tasks.length);
  const errors = new Map();
  let nextIndex = 0;
  const worker = async () => {
    while (nextIndex < tasks.length) {
      const index = nextIndex;
      nextIndex += 1;
      try {
        results[index] = await tasks[index]();
      } catch (error) {
        errors.set(index, error); // 记录但不中断：其余任务要跑完（fail-after-settle）
      }
    }
  };
  const workers = [];
  for (let i = 0; i < concurrency; i += 1) {
    workers.push(worker());
  }
  await Promise.all(workers);
  if (errors.size > 0) {
    const firstFailedIndex = Math.min(...errors.keys());
    throw errors.get(firstFailedIndex);
  }
  return results;
};

module.exports = { runPipeline };
