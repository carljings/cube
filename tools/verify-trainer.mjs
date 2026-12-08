// 十字训练：题库与页面判定逻辑的独立验算。转动作用直接取 cubing.js KPuzzle 的转动数据，
// 搜索另写一遍（不引用 src/solver/search.js 与 core.js 的转移表）；被测对象是页面实际调用的 src/trainer/cross.js。
//   1) 十字最少步：另写 BFS 求 4 条白棱的精确距离，核对题库距离、距离分布，
//      以及 cross.js 的 dist / optimal / grade 在题库和随机状态上的结果（每条最短解都在 KPuzzle 中复算）。
//   2) 扩展十字：每道题的全部 15 种槽位组合，用双向搜索（自目标反向 BFS 5 层 + 自打乱正向枚举 k−5 层）
//      求 k 步内的最少步数，核对题库的 L、best 与“最多组数的组合唯一”；最少步路线条数另用 DFS 计数核对；
//      每条路线、出题用的构造路线（恰好 k 步）和“先十字再插入”的对照路线都在 KPuzzle 中复算；
//      页面判定函数 evalXCross 在这些路线和随机方案上的结论（十字 + 哪几组）与 KPuzzle 逐项比对。
//   3) 跟踪一组：在随机打乱上出题，核对 4 个选项互不相同、恰有一个正确、都看得清（角棱在顶层或本槽），
//      正确项与 KPuzzle 复算一致；“接着做这一组”在 KPuzzle 中复算；F2L 情况编号的槽位换算逐一核对。
// 用法：node tools/verify-trainer.mjs [随机状态数，默认 3000]
import { cube3x3x3 } from "cubing/puzzles";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { CubeCore, CubeState, invertNames } from "../src/solver/core.js";
import { makeCrossTrainer, buildPairQuestion, pairFollowUp, pairInView, f2lCaseForSlot, evalXCross, SLOT_INFO } from "../src/trainer/cross.js";

const N_RAND = Number(process.argv[2] || 3000);
const t0 = performance.now();
const kp = await cube3x3x3.kpuzzle();
// BANK 环境变量只用于“故意改坏题库”的自测，确认本工具确实能发现错误
const bankBytes = readFileSync(process.env.BANK || new URL("../src/data/trainer.json", import.meta.url));
const libBytes = readFileSync(new URL("../src/data/library.json", import.meta.url));
const BANK = JSON.parse(bankBytes.toString("utf8"));
const LIB = JSON.parse(libBytes.toString("utf8"));
const failures = [];
const bad = (m) => { failures.push(m); if (failures.length <= 30) console.log("✗", m); };
const sha = (b) => createHash("sha256").update(b).digest("hex");

let seed = 0x7e57_1026;
const rnd = (n) => { seed = (seed + 0x6d2b79f5) | 0; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n); };
const rand01 = () => rnd(1 << 30) / (1 << 30);

// ---------- 单个块“位置*朝向数 + 朝向”在每个面转动下的去向（直接由 KPuzzle 转动数据推出） ----------
const FACES = ["U", "D", "L", "R", "F", "B"];
const MOVES = FACES.flatMap((f) => [f, f + "2", f + "'"]);
function codeMap(orbit, mod) {
  // KPuzzle 语义：新位置 n 上的块来自旧位置 perm[n]，朝向加 delta[n]
  return MOVES.map((m) => {
    const t = kp.moveToTransformation(m).transformationData[orbit];
    const out = new Int16Array(t.permutation.length * mod);
    t.permutation.forEach((o, n) => { for (let a = 0; a < mod; a++) out[o * mod + a] = n * mod + ((a + t.orientationDelta[n]) % mod); });
    return out;
  });
}
const EM = codeMap("EDGES", 2), CM = codeMap("CORNERS", 3);
// 规范写法：同一面不连写；相对两面只按 U→D、R→L、F→B 的先后（与题库生成时统计“最少步路线条数”的口径相同）
const AXIS = { U: 0, D: 0, R: 1, L: 1, F: 2, B: 2 }, ORDER = { U: 0, D: 1, R: 0, L: 1, F: 0, B: 1 };
const canFollow = (prev, j) => prev < 0 || AXIS[MOVES[prev][0]] !== AXIS[MOVES[j][0]] || ORDER[MOVES[j][0]] > ORDER[MOVES[prev][0]];

// ---------- KPuzzle 状态工具 ----------
const patOf = (names) => (names.length ? kp.defaultPattern().applyAlg(names.join(" ")) : kp.defaultPattern());
const after = (pat, names) => (names.length ? pat.applyAlg(names.join(" ")) : pat);
const eCode = (d, piece) => { const p = d.EDGES.pieces.indexOf(piece); return p * 2 + d.EDGES.orientation[p]; };
const cCode = (d, piece) => { const p = d.CORNERS.pieces.indexOf(piece); return p * 3 + d.CORNERS.orientation[p]; };
const CROSS = [4, 5, 6, 7];
const SLOT = { FR: { e: 8, c: 4 }, FL: { e: 9, c: 5 }, BR: { e: 10, c: 7 }, BL: { e: 11, c: 6 } };
const SLOTS = ["FR", "FL", "BR", "BL"];
const ctrOk = (d) => d.CENTERS.pieces.every((x, i) => x === i);
const crossDone = (d) => ctrOk(d) && CROSS.every((p) => d.EDGES.pieces[p] === p && d.EDGES.orientation[p] === 0);
const slotDone = (d, k) => { const s = SLOT[k]; return d.EDGES.pieces[s.e] === s.e && d.EDGES.orientation[s.e] === 0 && d.CORNERS.pieces[s.c] === s.c && d.CORNERS.orientation[s.c] === 0; };
const len = (names) => names.length;

// =============== 1) 十字：另写的 BFS ===============
const idx4 = (c) => ((c[3] * 24 + c[2]) * 24 + c[1]) * 24 + c[0];
const crossDist = new Uint8Array(24 ** 4).fill(255);
{
  const home = CROSS.map((p) => p * 2);
  crossDist[idx4(home)] = 0;
  let frontier = [home], d = 0;
  while (frontier.length) {
    const next = [];
    for (const c of frontier) for (let m = 0; m < 18; m++) { const n = c.map((x) => EM[m][x]); const i = idx4(n); if (crossDist[i] === 255) { crossDist[i] = d + 1; next.push(n); } }
    frontier = next; d++;
  }
}
const distOf = (d) => crossDist[idx4(CROSS.map((p) => eCode(d, p)))];
const dist = {};
for (const v of crossDist) if (v !== 255) dist[v] = (dist[v] || 0) + 1;
const report = {
  generatedAt: new Date().toISOString(), tool: "tools/verify-trainer.mjs（cubing.js KPuzzle 转动数据 + 另写的 BFS / 双向搜索）",
  trainerSha256: sha(bankBytes), librarySha256: sha(libBytes), crossDistribution: dist,
  cross: {}, random: {}, grade: {}, xcross: { puzzles: 0, subsetsChecked: 0, routes: 0, constructs: 0, constructIsOptimal: 0, evalCases: 0, items: [] }, pair: {}, f2lSlotMap: {}, failures,
};
if (JSON.stringify(dist) !== JSON.stringify(Object.fromEntries(Object.entries(BANK.crossDistribution).map(([k, v]) => [k, v])))) bad(`十字距离分布与题库不同：${JSON.stringify(dist)} ≠ ${JSON.stringify(BANK.crossDistribution)}`);
console.log("十字距离分布（独立 BFS）", JSON.stringify(dist));

const core = new CubeCore(kp);
const T = makeCrossTrainer(core);
// 页面函数给出的最短解：长度、首步互不相同、在 KPuzzle 中复算
function checkOptimal(scramble, d, where) {
  const st = T.stateOf(scramble);
  if (T.dist(st) !== d) { bad(`${where}：cross.js 距离 ${T.dist(st)} ≠ 独立 BFS ${d}`); return false; }
  const o = T.optimal(st);
  const sols = [o.primary, ...o.alternatives];
  const firsts = new Set();
  let ok = o.length === d && o.count >= 1;
  const p0 = patOf(scramble);
  for (const s of sols) {
    if (len(s) !== d || !crossDone(after(p0, s).patternData)) ok = false;
    if (s.length) { if (firsts.has(s[0])) ok = false; firsts.add(s[0]); }
  }
  if (!ok) bad(`${where}：optimal() 结果不对 ${JSON.stringify({ d, o: { length: o.length, primary: o.primary, alternatives: o.alternatives } })}`);
  return ok;
}
for (const level of ["l1", "l24"]) {
  let ok = 0;
  const byD = {};
  for (const [i, q] of BANK.cross[level].entries()) {
    const names = q.s.split(" ");
    const d = distOf(patOf(names).patternData);
    byD[d] = (byD[d] || 0) + 1;
    if (d !== q.d) { bad(`十字题 ${level} #${i + 1}：独立 BFS ${d} ≠ 题库 ${q.d}`); continue; }
    if ((level === "l1" && d !== 1) || (level === "l24" && (d < 2 || d > 4))) bad(`十字题 ${level} #${i + 1}：距离 ${d} 不在本级范围`);
    if (checkOptimal(names, d, `十字题 ${level} #${i + 1}`)) ok++;
  }
  report.cross[level] = { puzzles: BANK.cross[level].length, ok, byDistance: byD };
}
console.log("十字题库", JSON.stringify(report.cross));

// 随机状态（30 步随机面转动）：页面在线计算的 dist / optimal 与独立 BFS 一致
const randomSeq = (k) => { const out = []; while (out.length < k) { const f = FACES[rnd(6)]; if (out.length && out[out.length - 1][0] === f) continue; out.push(f + ["", "2", "'"][rnd(3)]); } return out; };
{
  let ok = 0;
  const byD = {};
  for (let i = 0; i < N_RAND; i++) {
    const names = randomSeq(30);
    const d = distOf(patOf(names).patternData);
    byD[d] = (byD[d] || 0) + 1;
    if (checkOptimal(names, d, `随机状态 #${i + 1}`)) ok++;
  }
  report.random = { states: N_RAND, ok, byDistance: byD };
  console.log("随机状态", JSON.stringify(report.random));
}

// grade()：任意方案按状态判定。与 KPuzzle 逐条白棱独立判定比对；十字成形但差一个 D 的提示也独立核对
{
  const LABEL_STATUS = (d, p) => { const pos = d.EDGES.pieces.indexOf(p); return pos === p ? (d.EDGES.orientation[pos] === 0 ? "ok" : "flipped") : "misplaced"; };
  let cases = 0, ok = 0;
  const check = (scramble, sol, what, mustBeDone = false) => {
    cases++;
    const st = T.stateOf(scramble);
    const g = T.grade(st, sol);
    const d = after(patOf(scramble), sol).patternData;
    const done = crossDone(d);
    let good = g.done === done && g.best === distOf(patOf(scramble).patternData);
    g.edges.forEach((e) => { if (e.status !== LABEL_STATUS(d, e.piece) || e.pos !== d.EDGES.pieces.indexOf(e.piece)) good = false; });
    const fix = done ? null : ["D", "D2", "D'"].find((m) => crossDone(after(patOf([...scramble, ...sol]), [m]).patternData)) || null;
    if ((g.dOffset || null) !== fix) good = false;
    if (done && g.extra !== g.moves - g.best) good = false;
    if (mustBeDone && !done) good = false;
    if (good) ok++; else bad(`grade（${what}）：${JSON.stringify({ scramble: scramble.join(" "), sol: sol.join(" "), g: { done: g.done, edges: g.edges.map((e) => e.status), dOffset: g.dOffset }, kp: { done, fix } })}`);
  };
  for (let i = 0; i < 600; i++) {
    const scr = randomSeq(30);
    const o = T.optimal(T.stateOf(scr));
    check(scr, o.primary, "最短解");
    check(scr, [...o.primary, "D"], "最短解 + D");
    check(scr, [...o.primary, "U", "R", "U'", "R'"], "最短解 + 不动十字的四步");
    check(scr, randomSeq(1 + rnd(8)), "随机方案");
    if (o.primary.length > 1) check(scr, o.primary.slice(0, -1), "少最后一步");
    // 任意有效方案：先随便拧几步，再接从那里出发的最短解——十字完成但通常不是最少步，页面必须同样判为完成
    const pre = randomSeq(1 + rnd(4));
    check(scr, [...pre, ...T.optimal(T.stateOf([...scr, ...pre])).primary], "随机前缀 + 从那里出发的最短解", true);
  }
  report.grade = { cases, ok };
  console.log("grade", JSON.stringify(report.grade));
}

// =============== 2) 扩展十字：双向搜索 ===============
// 被跟踪的块：4 条白棱 + 组合里每组的棱、角。状态编码：不超过 11 个 24 进制位时用一个整数（小于 2^53），
// 四组全选时有 12 位，拆成两段拼成字符串，避免整数溢出造成的碰撞。
function tracker(T_) {
  const pieces = [...CROSS.map((p) => ({ t: "e", p })), ...T_.flatMap((k) => [{ t: "e", p: SLOT[k].e }, { t: "c", p: SLOT[k].c }])];
  const home = pieces.map((x) => (x.t === "e" ? x.p * 2 : x.p * 3));
  const maps = pieces.map((x) => (x.t === "e" ? EM : CM));
  const num = (c, a, b) => { let k = 0; for (let i = b - 1; i >= a; i--) k = k * 24 + c[i]; return k; };
  const enc = pieces.length <= 11 ? (c) => num(c, 0, c.length) : (c) => `${num(c, 0, 6)}:${num(c, 6, c.length)}`;
  const step = (c, m) => c.map((x, i) => maps[i][m][x]);
  const fromPat = (d) => pieces.map((x) => (x.t === "e" ? eCode(d, x.p) : cCode(d, x.p)));
  return { home, enc, step, fromPat };
}
const BACK = 5;
function backward(tk) {
  // 自目标反向 BFS（18 个转动的集合对求逆封闭，所以“到目标的距离” = 从目标出发的距离）
  const map = new Map([[tk.enc(tk.home), 0]]);
  let frontier = [tk.home];
  for (let d = 1; d <= BACK; d++) {
    const next = [];
    for (const c of frontier) for (let m = 0; m < 18; m++) { const n = tk.step(c, m); const k = tk.enc(n); if (!map.has(k)) { map.set(k, d); next.push(n); } }
    frontier = next;
  }
  return map;
}
// k 步内最少步数（null = k 步内做不到）：正向枚举 0..k−BACK 层，与反向表拼接
function minWithin(tk, map, start, k) {
  let best = Infinity;
  const F = k - BACK;
  const dfs = (c, depth, prev) => {
    const hit = map.get(tk.enc(c));
    if (hit !== undefined && depth + hit < best) best = depth + hit;
    if (depth === F) return;
    for (let m = 0; m < 18; m++) if (canFollow(prev, m)) dfs(tk.step(c, m), depth + 1, m);
  };
  dfs(start, 0, -1);
  return best <= k ? best : null;
}
// 恰好 L 步的规范写法解有几条（到 cap 为止）：剩余 ≤ BACK 步时用反向表的精确距离逐步下降，之前用十字距离剪枝
function countOptimal(tk, map, start, L, crossIdx, cap = 64) {
  let n = 0;
  const dfs = (c, depth, prev) => {
    if (n >= cap) return;
    const r = L - depth;
    if (r <= BACK) { if (map.get(tk.enc(c)) !== r) return; if (r === 0) { n++; return; } }
    else if (crossDist[idx4(crossIdx(c))] > r) return;
    for (let m = 0; m < 18; m++) if (canFollow(prev, m)) dfs(tk.step(c, m), depth + 1, m);
  };
  dfs(start, 0, -1);
  return n;
}
{
  const subsets = [];
  for (let mask = 1; mask < 16; mask++) subsets.push(SLOTS.filter((_, i) => mask & (1 << i)));
  const keyOf = (S) => SLOTS.filter((k) => S.includes(k)).join("+");
  const items = BANK.xcross;
  const L = items.map(() => ({}));
  const tx = performance.now();
  for (const S of subsets) {
    const tk = tracker(S);
    const map = backward(tk);
    items.forEach((q, i) => { L[i][keyOf(S)] = minWithin(tk, map, tk.fromPat(patOf(q.s.split(" ")).patternData), q.k); });
    report.xcross.subsetsChecked += items.length;
    // 本组合正好是题目答案时：数一数最少步路线
    items.forEach((q, i) => {
      if (keyOf(q.slots) !== keyOf(S) || L[i][keyOf(S)] == null) return;
      const c = countOptimal(tk, map, tk.fromPat(patOf(q.s.split(" ")).patternData), L[i][keyOf(S)], (c) => c.slice(0, 4));
      L[i]._count = c >= 64 ? "64+" : c;
    });
  }
  console.log(`扩展十字：15 种组合 × ${items.length} 题的双向搜索用时 ${((performance.now() - tx) / 1000).toFixed(1)} s`);
  for (const [i, q] of items.entries()) {
    const names = q.s.split(" ");
    const p0 = patOf(names);
    const res = { id: q.id, k: q.k, slots: q.slots, best: q.best, ok: true };
    const fail = (m) => { res.ok = false; bad(`扩展十字 ${q.id}：${m}`); };
    if (distOf(p0.patternData) !== q.dc) fail(`十字距离 ${distOf(p0.patternData)} ≠ 题库 ${q.dc}`);
    for (const S of subsets) { const k = keyOf(S); if ((L[i][k] ?? null) !== (q.L[k] ?? null)) fail(`组合 ${k} 的 k 步内最少步数：独立 ${L[i][k]} ≠ 题库 ${q.L[k]}`); }
    const feas = subsets.filter((S) => L[i][keyOf(S)] != null);
    const maxN = Math.max(...feas.map((S) => S.length));
    const maximal = feas.filter((S) => S.length === maxN);
    if (maxN !== q.n || maximal.length !== 1 || keyOf(maximal[0]) !== keyOf(q.slots)) fail(`最多组数的组合不是唯一的 ${keyOf(q.slots)}（独立：${maximal.map(keyOf).join(" / ")}）`);
    if (L[i][keyOf(q.slots)] !== q.best || q.best > q.k) fail(`best ${q.best} 与独立结果 ${L[i][keyOf(q.slots)]} 不符或超过 k`);
    if (String(L[i]._count) !== String(q.optimalCount)) fail(`最少步路线条数：独立 ${L[i]._count} ≠ 题库 ${q.optimalCount}`);
    const firsts = new Set();
    for (const r of q.routes) {
      const mv = r.split(" ");
      const d = after(p0, mv).patternData;
      if (mv.length !== q.best || !crossDone(d) || !q.slots.every((k) => slotDone(d, k))) fail(`路线 ${r} 复算失败`);
      if (firsts.has(mv[0][0])) fail(`路线起手面重复：${r}`);
      firsts.add(mv[0][0]);
      report.xcross.routes++;
      // 页面判定函数对这条路线的结论
      const e = evalXCross(core, T.stateOf(names), mv);
      if (!e.cross || !q.slots.every((k) => e.slots.includes(k)) || e.moves !== q.best) fail(`evalXCross 对路线 ${r} 的判定不对`);
    }
    // 出题用的构造路线：恰好 k 步，能完成十字 + 这几组；最少步不超过它
    const con = (q.construct || "").split(" ").filter(Boolean);
    {
      const d = after(p0, con).patternData;
      if (con.length !== q.k || !crossDone(d) || !q.slots.every((k) => slotDone(d, k)) || q.best > con.length) fail(`构造路线 ${q.construct} 复算失败或长度不是 k`);
      else report.xcross.constructs++;
      if (con.length === q.best) report.xcross.constructIsOptimal++;
    }
    // 页面判定函数对任意方案的结论（十字是否完成、哪几组完成）与 KPuzzle 逐项比对
    const evalCheck = (mv, what) => {
      const e = evalXCross(core, T.stateOf(names), mv);
      const d = after(p0, mv).patternData;
      const slots = SLOTS.filter((k) => slotDone(d, k));
      report.xcross.evalCases++;
      if (e.cross !== crossDone(d) || e.slots.join() !== slots.join()) fail(`evalXCross（${what}）与 KPuzzle 不一致：${mv.join(" ")} → ${JSON.stringify({ page: [e.cross, e.slots], kp: [crossDone(d), slots] })}`);
    };
    // 对照：先最少步十字、再逐组插入
    const cf = q.crossFirst;
    const cmv = cf.cross.split(" ").filter(Boolean);
    let pat = after(p0, cmv);
    if (cmv.length !== q.dc || cf.crossLen !== q.dc || !crossDone(pat.patternData)) fail("对照路线的十字不是最少步或没完成");
    const done = [];
    let total = cmv.length;
    for (const pp of cf.pairs) {
      const mv = pp.moves.split(" ").filter(Boolean);
      pat = after(pat, mv); done.push(pp.slot); total += mv.length;
      if (!crossDone(pat.patternData) || !done.every((k) => slotDone(pat.patternData, k))) fail(`对照路线插入 ${pp.slot} 后检查失败`);
    }
    if (total !== cf.total || keyOf(done) !== keyOf(q.slots) || cf.total - q.best < 2) fail(`对照路线总步数 ${total} / ${cf.total} 或组合不符`);
    evalCheck(con, "构造路线");
    evalCheck([...con, "U"], "构造路线 + U（不碰十字和槽）");
    evalCheck([...cmv, ...cf.pairs.flatMap((pp) => pp.moves.split(" ").filter(Boolean))], "先十字再插入");
    evalCheck([...q.routes[0].split(" "), "R", "U", "R'"], "最少步路线 + R U R'");
    evalCheck(cmv, "只做十字");
    evalCheck(randomSeq(1 + rnd(10)), "随机方案");
    report.xcross.items.push(res);
  }
  report.xcross.puzzles = items.length;
  report.xcross.ok = report.xcross.items.filter((x) => x.ok).length;
  console.log("扩展十字", JSON.stringify({ puzzles: report.xcross.puzzles, ok: report.xcross.ok, subsetsChecked: report.xcross.subsetsChecked, routes: report.xcross.routes, constructs: report.xcross.constructs, constructIsOptimal: report.xcross.constructIsOptimal, evalCases: report.xcross.evalCases }));
}

// =============== 3) 跟踪一组 ===============
{
  let questions = 0, ok = 0, skipped = 0, follow = 0, followOk = 0;
  for (let i = 0; i < 400; i++) {
    const scr = randomSeq(30);
    const st = T.stateOf(scr);
    const cross = T.optimal(st).primary;
    const p1 = after(patOf(scr), cross).patternData;
    for (const slot of SLOTS) {
      const q = buildPairQuestion(core, scr, cross, slot, rand01);
      const s = SLOT[slot];
      const cc = cCode(p1, s.c), ec = eCode(p1, s.e);
      const inView = (((cc / 3) | 0) < 4 || ((cc / 3) | 0) === s.c) && ((ec >> 1) < 4 || (ec >> 1) === s.e);
      if (inView !== pairInView(T.stateOf([...scr, ...cross]), slot)) bad(`pairInView 与独立判定不同（${slot}）`);
      if (!q) { skipped++; if (inView) { /* 看得清但干扰项凑不满 3 个：页面会换一组或换题 */ } continue; }
      questions++;
      let good = q.options.length === 4 && q.options.filter((o) => o.correct).length === 1 && q.answer === q.options.findIndex((o) => o.correct);
      const keys = new Set();
      for (const o of q.options) {
        const d = patOf(o.moves).patternData;
        const k = `${cCode(d, s.c)},${eCode(d, s.e)}`;
        if (k !== o.key) good = false;
        keys.add(k);
        const c = cCode(d, s.c), e = eCode(d, s.e);
        if (!((((c / 3) | 0) < 4 || ((c / 3) | 0) === s.c) && ((e >> 1) < 4 || (e >> 1) === s.e))) good = false;
        if (o.correct && k !== `${cc},${ec}`) good = false;
      }
      if (keys.size !== 4) good = false;
      if (good) ok++; else bad(`跟踪一组选择题不合格：${scr.join(" ")} / ${slot}`);
      const f = pairFollowUp(core, scr, cross, slot, LIB.F2L);
      const solvedAlready = slotDone(p1, slot);
      if (!solvedAlready) {
        follow++;
        if (!f) bad(`“接着做这一组”没找到公式：${scr.join(" ")} / ${slot}`);
        else {
          const d = after(patOf(scr), [...cross, ...f.toFR, ...f.auf, ...f.names, ...f.back]).patternData;
          if (crossDone(d) && slotDone(d, slot)) followOk++; else bad(`“接着做这一组”复算失败：${scr.join(" ")} / ${slot} / ${f.id}`);
        }
      }
    }
  }
  report.pair = { questions, ok, skipped, followUps: follow, followUpsOk: followOk };
  console.log("跟踪一组", JSON.stringify(report.pair));
}
// F2L 情况编号的槽位换算：把右前槽的每种情况“搬”到四个槽，页面函数要认出同一个编号
{
  let n = 0, ok = 0;
  for (const c of LIB.F2L) for (const slot of SLOTS) {
    const r = SLOT_INFO[slot].toFR;
    const st = CubeState.solved().applyAll(core, core.parse([...r, ...c.setup, ...invertNames(r)]));
    n++;
    const hit = f2lCaseForSlot(core, st, slot, LIB.F2L);
    if (st.centersOk() && hit.id === c.id) ok++; else bad(`F2L ${c.id} 搬到 ${slot} 后识别为 ${JSON.stringify(hit)}`);
  }
  report.f2lSlotMap = { checks: n, ok };
  console.log("F2L 槽位换算", JSON.stringify(report.f2lSlotMap));
}

report.summary = { failures: failures.length, seconds: Number(((performance.now() - t0) / 1000).toFixed(1)) };
mkdirSync(new URL("../reports/", import.meta.url), { recursive: true });
writeFileSync(process.env.REPORT || new URL("../reports/verify-trainer.json", import.meta.url), JSON.stringify(report, null, 1));
console.log(`失败 ${failures.length}；用时 ${report.summary.seconds} s`);
process.exit(failures.length ? 1 : 0);
