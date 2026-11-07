# dep-order

data/graph.json 描述模块依赖（{"A": ["B"], ...} = A 依赖 B）。src/index.js 应输出 out/build-order.json：合法时为拓扑序数组（被依赖者在前；同层候选按字母序取），含环时输出 {"error":"cycle"}。当前实现是无脑的键序，请实现 Kahn 算法。
