// 生成“十字训练”题库 src/data/trainer.json（只在构建期运行；页面只读题库，不在浏览器里做重搜索）。
//   cross.l1 / cross.l24：十字最少 1 步 / 2–4 步的题。先按精确距离表均匀抽一个十字棱状态（2–4 步时三种距离各占三分之一），
//     其余块完全随机（合法性由构造保证：扭转、翻转、奇偶），再用 cubing.js 两阶段求解器求出整个状态的解，取其逆作打乱——
//     打乱只是“一串能拧出这个状态的转动”，不会泄露十字答案。
//   xcross：从“十字 + N 组已完成、其余块完全随机”出发，随机 k 步反向打乱，于是一定存在 ≤ k 步的 X/XX/XXXCross（N = 1/2/3）；
//     这 k 步倒过来就是“构造路线”（construct），它只证明有解，本身不一定最短。
//     对四个槽位的全部 15 种组合做 ≤ k 步穷尽搜索（tools/lib-xcross.mjs），记录每种组合最少几步（或“k 步内不可能”）。
//     只保留“k 步内最多能带 N 组，且这 N 组唯一”的题，答案清楚；同时给出最短路线（含不同起手）与“先十字、再逐组插入”的对比。
// 用法：node tools/gen-trainer.mjs [种子]
import { cube3x3x3 } from "cubing/puzzles";
import { experimentalSolve3x3x3IgnoringCenters } from "cubing/search";
import { KPattern } from "cubing/kpuzzle";
import { writeFileSync } from "node:fs";
import { CubeCore, CubeState, simplifyNames, invertNames } from "../src/solver/core.js";
import { MethodSolver } from "../src/solver/methods.js";
import { algToNames } from "../src/solver/notation.js";
import { makeXSearch, SLOTS, SLOT_KEYS } from "./lib-xcross.mjs";

const SEED = Number(process.argv[2] || 20261022);
const SCALE = Number(process.env.SCALE || 1); // 只用于试跑（缩小题量）；正式生成用默认 1
const sized = (n) => Math.max(1, Math.round(n * SCALE));
const kp = await cube3x3x3.kpuzzle();
const core = new CubeCore(kp);
const solver = new MethodSolver(core);
const P = solver.P;
const face18 = solver.face18;
const X = makeXSearch(core, face18);
const crossTab = X.crossTable;
const t0 = performance.now();

let seed = SEED;
const rnd = (n) => { seed = (seed + 0x6d2b79f5) | 0; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n); };
const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = rnd(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const parity = (perm) => { const seen = new Array(perm.length).fill(false); let s = 0; for (let i = 0; i < perm.length; i++) { if (seen[i]) continue; let j = i, len = 0; while (!seen[j]) { seen[j] = true; j = perm[j]; len++; } s += len - 1; } return s % 2; };
const fail = (m) => { throw new Error(m); };

// 固定部分之外完全随机：ep/cp 中 -1 的位置由剩余块均匀随机填充，朝向随机，再修正翻转、扭转与奇偶
function fillRandom(ep, eo, cp, co) {
  const freeEP = [], freeCP = [];
  for (let i = 0; i < 12; i++) if (ep[i] < 0) freeEP.push(i);
  for (let i = 0; i < 8; i++) if (cp[i] < 0) freeCP.push(i);
  const usedE = new Set(Array.from(ep).filter((x) => x >= 0)), usedC = new Set(Array.from(cp).filter((x) => x >= 0));
  const pe = shuffle([...Array(12).keys()].filter((x) => !usedE.has(x))), pc = shuffle([...Array(8).keys()].filter((x) => !usedC.has(x)));
  freeEP.forEach((p, i) => { ep[p] = pe[i]; eo[p] = rnd(2); });
  freeCP.forEach((p, i) => { cp[p] = pc[i]; co[p] = rnd(3); });
  const fl = eo.reduce((a, b) => a + b, 0) % 2; if (fl) eo[freeEP[0]] ^= 1;
  const tw = co.reduce((a, b) => a + b, 0) % 3; if (tw) co[freeCP[0]] = (co[freeCP[0]] + 3 - tw) % 3;
  if (parity(Array.from(cp)) !== parity(Array.from(ep))) { const [a, b] = freeEP; [ep[a], ep[b]] = [ep[b], ep[a]]; }
  const s = new CubeState(Int8Array.from(ep), Int8Array.from(eo), Int8Array.from(cp), Int8Array.from(co), Int8Array.from([0, 1, 2, 3, 4, 5]));
  if (s.eo.reduce((a, b) => a + b, 0) % 2 || s.co.reduce((a, b) => a + b, 0) % 3 || parity(Array.from(s.cp)) !== parity(Array.from(s.ep))) fail("构造出的状态不合法");
  return s;
}
const emptyArrays = () => ({ ep: new Array(12).fill(-1), eo: new Array(12).fill(0), cp: new Array(8).fill(-1), co: new Array(8).fill(0) });

// 打乱 = 两阶段求解器给出的解之逆；再用两套状态表示核对“打乱确实拧出这个状态”
async function scrambleFor(st) {
  const pattern = new KPattern(kp, st.toPatternData());
  const sol = await experimentalSolve3x3x3IgnoringCenters(pattern);
  const names = algToNames(sol.invert().toString());
  if (CubeState.solved().applyAll(core, core.parse(names)).key() !== st.key()) fail("打乱复现失败（本站状态）");
  const back = kp.defaultPattern().applyAlg(names.join(" ")).patternData;
  const d = st.toPatternData();
  if (back.EDGES.pieces.join() !== d.EDGES.pieces.join() || back.EDGES.orientation.join() !== d.EDGES.orientation.join() || back.CORNERS.pieces.join() !== d.CORNERS.pieces.join() || back.CORNERS.orientation.join() !== d.CORNERS.orientation.join()) fail("打乱复现失败（cubing.js）");
  return names;
}
const crossIdx = (st) => { let x = 0; for (let i = 3; i >= 0; i--) x = x * 24 + st.edgeCodeOf(4 + i); return x; };
const crossDist = (st) => crossTab.dist[crossIdx(st)];

// ---------------- 十字题 ----------------
const byDist = Array.from({ length: 9 }, () => []);
for (let i = 0; i < crossTab.dist.length; i++) { const d = crossTab.dist[i]; if (d !== 255) byDist[d].push(i); }
const cross = { l1: [], l24: [] };
for (const [level, ds, count0] of [["l1", [1], 60], ["l24", [2, 3, 4], 240]]) {
  const count = sized(count0);
  const seen = new Set();
  for (let i = 0; i < count; i++) {
    const d = ds[i % ds.length];
    let st;
    for (;;) {
      let x = byDist[d][rnd(byDist[d].length)];
      const a = emptyArrays();
      for (let k = 0; k < 4; k++) { const code = x % 24; x = Math.floor(x / 24); a.ep[code >> 1] = 4 + k; a.eo[code >> 1] = code & 1; }
      st = fillRandom(a.ep, a.eo, a.cp, a.co);
      if (!seen.has(st.key())) { seen.add(st.key()); break; }
    }
    if (crossDist(st) !== d) fail("十字距离不符");
    const scr = await scrambleFor(st);
    cross[level].push({ s: scr.join(" "), d });
  }
}
console.log(`十字题：1 步 ${cross.l1.length} 题，2–4 步 ${cross.l24.length} 题（${((performance.now() - t0) / 1000).toFixed(1)} s）`);

// ---------------- 扩展十字题 ----------------
const subsets = [];
for (let m = 1; m < 16; m++) subsets.push(SLOT_KEYS.filter((_, i) => m & (1 << i)));
subsets.sort((a, b) => a.length - b.length);
const keyOf = (T) => SLOT_KEYS.filter((k) => T.includes(k)).join("+");
const slotSolved = (st, k) => st.cornerOk(SLOTS[k].c) && st.edgeOk(SLOTS[k].e);
const AX = { U: 0, D: 0, L: 1, R: 1, F: 2, B: 2 };
function randomSeq(k) {
  const out = [];
  while (out.length < k) {
    const f = "UDLRFB"[rnd(6)];
    const a = out[out.length - 1], b = out[out.length - 2];
    if (a && a[0] === f) continue;
    if (a && b && AX[a[0]] === AX[f] && AX[b[0]] === AX[f]) continue;
    out.push(f + ["", "2", "'"][rnd(3)]);
  }
  return out;
}
// 先十字（最少步，沿距离表下降）、再逐组用本站 F2L 表插入：取总步数最少的顺序
function crossFirst(st, S) {
  const t = st.clone();
  const cr = solver.descend(t, crossTab, face18);
  let best = null;
  const orders = S.length === 1 ? [S] : S.length === 2 ? [S, [S[1], S[0]]] : [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]].map((o) => o.map((i) => S[i]));
  for (const order of orders) {
    const u = t.clone(), parts = [], done = [];
    let ok = true;
    for (const k of order) {
      const r = solver.solvePair(u, k, done);
      if (!r) { ok = false; break; }
      u.applyAll(core, core.parse(r.names)); done.push(k); parts.push({ slot: k, moves: r.names.join(" ") });
    }
    if (!ok || !P.cross(u) || !done.every((k) => slotSolved(u, k))) continue;
    const total = cr.length + parts.reduce((n, p) => n + p.moves.split(" ").filter(Boolean).length, 0);
    if (!best || total < best.total) best = { cross: core.names(cr).join(" "), crossLen: cr.length, pairs: parts, total };
  }
  return best;
}
const xcross = [];
const XPLAN = [["X", 1, [6, 7], 40], ["XX", 2, [7, 8], 30], ["XXX", 3, [8, 9], 20]];
const stats = { tried: 0, rejected: {}, nodes: 0 };
const reject = (why) => { stats.rejected[why] = (stats.rejected[why] || 0) + 1; };
for (const [type, N, ks, count0] of XPLAN) {
  const count = sized(count0);
  const combos = subsets.filter((T) => T.length === N);
  let made = 0, guard = 0;
  while (made < count) {
    if (++guard > count * 400) fail(`${type} 题生成过慢`);
    const S = combos[made % combos.length];
    const k = ks[rnd(ks.length)];
    stats.tried++;
    // 基态：十字 + S 已完成，其余完全随机
    const a = emptyArrays();
    for (const p of [4, 5, 6, 7]) { a.ep[p] = p; a.eo[p] = 0; }
    for (const s of S) { const { c, e } = SLOTS[s]; a.ep[e] = e; a.cp[c] = c; }
    const base = fillRandom(a.ep, a.eo, a.cp, a.co);
    const q = randomSeq(k);
    const st = base.clone().applyAll(core, core.parse(q));
    if (P.cross(st) || S.some((s) => slotSolved(st, s))) { reject("打乱后已有目标完成"); continue; }
    const dc = crossDist(st);
    if (dc < 4) { reject("十字太短"); continue; }
    // 全部组合：k 步内的最少步数（null = k 步内不可能，已穷尽）
    const L = {};
    let aborted = false;
    for (const T of subsets) {
      if (subsets.some((U) => U.length < T.length && U.every((x) => T.includes(x)) && L[keyOf(U)] === null)) { L[keyOf(T)] = null; continue; }
      const r = X.search(st, T, k);
      stats.nodes += r.nodes;
      if (!r.exhausted) { aborted = true; break; }
      L[keyOf(T)] = r.length;
    }
    if (aborted) { reject("搜索超出节点上限"); continue; }
    if (L[keyOf(S)] == null) fail("构造保证的组合在 k 步内无解——不应发生");
    const feasible = subsets.filter((T) => L[keyOf(T)] != null);
    const maxN = Math.max(...feasible.map((T) => T.length));
    const maximal = feasible.filter((T) => T.length === maxN);
    if (maxN !== N) { reject(`k 步内最多能带 ${maxN} 组（≠ ${N}）`); continue; }
    if (maximal.length !== 1) { reject("最多组数的组合不唯一"); continue; }
    // 最短路线：在最少步数处收集全部解，按首步去重，取前 4 条
    const all = X.search(st, S, L[keyOf(S)], { all: true, cap: 64 });
    const routes = [];
    const firsts = new Set();
    for (const s of all.solutions) { const f = s.length ? core.moveNames[s[0]][0] : ""; if (firsts.has(f)) continue; firsts.add(f); routes.push(core.names(s).join(" ")); if (routes.length >= 4) break; }
    // 每条路线都在本站状态上复算一次
    for (const r of routes) { const t = st.clone().applyAll(core, core.parse(r)); if (!P.cross(t) || !S.every((s) => slotSolved(t, s))) fail("路线复算失败"); }
    const cf = crossFirst(st, S);
    if (!cf) { reject("先十字再插入的对照路线失败"); continue; }
    // 一起规划要真的省步：比“最少步十字 + 本站 F2L 表逐组插入”至少少 2 步（否则这题练不出 XCross 的意义）
    if (cf.total - L[keyOf(S)] < 2) { reject("一起规划不省步"); continue; }
    const scr = await scrambleFor(st);
    xcross.push({ id: `${type}-${made + 1}`, type, n: N, k, s: scr.join(" "), slots: S, dc, L, best: L[keyOf(S)], routes, optimalCount: all.solutions.length >= 64 ? "64+" : all.solutions.length, construct: invertNames(q).join(" "), crossFirst: cf });
    made++;
  }
  console.log(`${type}：${made} 题（${((performance.now() - t0) / 1000).toFixed(1)} s）`);
}
console.log("扩展十字：尝试", stats.tried, "淘汰", JSON.stringify(stats.rejected), "搜索节点", stats.nodes);

const out = {
  generatedAt: new Date().toISOString(),
  seed: SEED,
  note: "打乱由 cubing.js 两阶段求解器求出整个状态的解再取逆；十字距离按 18 个面转动（HTM）计；扩展十字的“最少步”为 k 步内穷尽搜索结果。",
  crossDistribution: Object.fromEntries(byDist.map((a, d) => [d, a.length])),
  cross, xcross,
};
writeFileSync(new URL("../src/data/trainer.json", import.meta.url), JSON.stringify(out));
console.log("写入 src/data/trainer.json", JSON.stringify(out).length, "字节；用时", ((performance.now() - t0) / 1000).toFixed(1), "s");
process.exit(0);
