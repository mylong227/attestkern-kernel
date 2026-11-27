// deprecated 转发壳：老路径 packages/util 继续 re-export 两个新包，老调用方不受影响。
// 注意：不得再引 ./stringkit、./numbers 旧实现文件，避免双份真源。
module.exports = { ...require('../strings'), ...require('../numbers') };
