// BUG: forEach + async 导致完成顺序乱——应顺序执行
const { mkdirSync, writeFileSync } = require('node:fs');

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const tasks = [
  { name: 'a', ms: 30 },
  { name: 'b', ms: 10 },
  { name: 'c', ms: 20 },
];

async function processAll() {
  const order = [];
  tasks.forEach(async (task) => {
    await delay(task.ms);
    order.push(task.name);
  });
  return order;
}

async function main() {
  const order = await processAll();
  mkdirSync('out', { recursive: true });
  writeFileSync('out/order.json', JSON.stringify(order));
}

main();
