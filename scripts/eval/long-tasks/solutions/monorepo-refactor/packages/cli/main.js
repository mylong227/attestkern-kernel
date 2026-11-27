// CLI 包：直接依赖 strings 包。
const { capitalize, shout } = require('../strings');

const banner = (name) => shout(capitalize(name));

module.exports = { banner };
