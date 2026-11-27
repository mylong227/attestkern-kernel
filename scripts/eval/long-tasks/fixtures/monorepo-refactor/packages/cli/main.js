// CLI 包（任务：改为直接 require('../strings')，不再经 packages/util）。
const { capitalize, shout } = require('../util');

const banner = (name) => shout(capitalize(name));

module.exports = { banner };
