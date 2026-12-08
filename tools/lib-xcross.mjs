// 生成期专用：十字 + 若干 F2L 组（X/XX/XXXCross）的最少步搜索（只用 18 个面转动，HTM）。
// IDA*：剪枝 = max(十字 4 棱精确距离, 每组“角 + 棱 + 两条十字棱”的精确距离 ×2)。所有剪枝表都是精确距离的下界，
// 因此在给定步数内“找不到”就是穷尽证明（除非触到节点上限——那种题直接丢弃，不进题库）。
import { buildTable, makeMovePruner } from "../src/solver/search.js";

export const SLOTS = {
  FR: { c: 4, e: 8, adj: [4, 5], opp: [6, 7] },
  FL: { c: 5, e: 9, adj: [4, 7], opp: [5, 6] },
  BR: { c: 7, e: 10, adj: [5, 6], opp: [4, 7] },
  BL: { c: 6, e: 11, adj: [6, 7], opp: [4, 5] },
};
export const SLOT_KEYS = ["FR", "FL", "BR", "BL"];
const CROSS = [4, 5, 6, 7];

export function makeXSearch(core, face18) {
  const cross = buildTable(core, CROSS, [], face18);
  const tabs = {};
  for (const k of SLOT_KEYS) {
    const s = SLOTS[k];
    tabs[k] = [buildTable(core, [s.e, ...s.adj], [s.c], face18), buildTable(core, [s.e, ...s.opp], [s.c], face18)];
  }
  const allow = makeMovePruner(core, face18);
  const nm = face18.length;

  // 返回 { length, solutions: [[core 下标...]...], exhausted, nodes }；length = null 表示 maxDepth 内无解（已穷尽）
  function search(state, slots, maxDepth, { all = false, cap = 48, nodeLimit = 4e8 } = {}) {
    const E = [...CROSS, ...slots.map((k) => SLOTS[k].e)], C = slots.map((k) => SLOTS[k].c);
    const nE = E.length, n = nE + C.length;
    const home = Int32Array.from([...E.map((p) => p * 2), ...C.map((p) => p * 3)]);
    const tl = [{ dist: cross.dist, idx: [0, 1, 2, 3] }];
    slots.forEach((k, si) => {
      const s = SLOTS[k], ei = 4 + si, ci = nE + si, ix = (p) => CROSS.indexOf(p);
      tl.push({ dist: tabs[k][0].dist, idx: [ei, ix(s.adj[0]), ix(s.adj[1]), ci] });
      tl.push({ dist: tabs[k][1].dist, idx: [ei, ix(s.opp[0]), ix(s.opp[1]), ci] });
    });
    const trans = face18.map((m) => [...E.map(() => core.eCode[m]), ...C.map(() => core.cCode[m])]);
    const h = (c) => {
      let best = 0;
      for (const t of tl) { const i = t.idx; const d = t.dist[c[i[0]] + 24 * (c[i[1]] + 24 * (c[i[2]] + 24 * c[i[3]]))]; if (d > best) best = d; }
      return best;
    };
    const stack = Array.from({ length: maxDepth + 2 }, () => new Int32Array(n));
    E.forEach((p, i) => { stack[0][i] = state.edgeCodeOf(p); });
    C.forEach((p, i) => { stack[0][nE + i] = state.cornerCodeOf(p); });
    const isGoal = (c) => { for (let i = 0; i < n; i++) if (c[i] !== home[i]) return false; return true; };
    const path = new Int32Array(maxDepth + 1);
    const sols = [];
    let nodes = 0, aborted = false;
    function dfs(depth, bound, prev) {
      const cur = stack[depth];
      if (depth === bound) { if (isGoal(cur)) { sols.push(Array.from(path.subarray(0, depth), (j) => face18[j])); return !all || sols.length >= cap; } return false; }
      if (depth + h(cur) > bound) return false;
      if (++nodes > nodeLimit) { aborted = true; return true; }
      const nxt = stack[depth + 1], row = allow[prev];
      for (let j = 0; j < nm; j++) {
        if (!row[j]) continue;
        const tr = trans[j];
        for (let i = 0; i < n; i++) nxt[i] = tr[i][cur[i]];
        path[depth] = j;
        if (dfs(depth + 1, bound, j)) return true;
      }
      return false;
    }
    if (isGoal(stack[0])) return { length: 0, solutions: [[]], exhausted: true, nodes: 0 };
    for (let bound = Math.max(1, h(stack[0])); bound <= maxDepth; bound++) {
      dfs(0, bound, nm);
      if (aborted) return { length: undefined, solutions: [], exhausted: false, nodes };
      if (sols.length) return { length: bound, solutions: sols, exhausted: true, nodes };
    }
    return { length: null, solutions: [], exhausted: true, nodes };
  }
  return { search, crossTable: cross };
}
