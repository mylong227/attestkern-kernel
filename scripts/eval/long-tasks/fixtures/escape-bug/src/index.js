// BUG: 漏了引号转义（属性注入面）
function htmlEscape(text) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

module.exports = { htmlEscape };
