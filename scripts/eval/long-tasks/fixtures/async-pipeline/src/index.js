// BUG: 串行 for-await —— limit 形同虚设；且首个失败立即 reject，未等其余任务跑完。
const runPipeline = async (tasks, limit) => {
  void limit;
  const results = [];
  for (const task of tasks) {
    results.push(await task());
  }
  return results;
};

module.exports = { runPipeline };
