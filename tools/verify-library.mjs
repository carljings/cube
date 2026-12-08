// 公式库独立验算：只用 cubing.js KPuzzle（applyAlg / patternData / 转动数据），不经过求解器的内部状态表示，
// 目标判定、情况归类、背景随机化都在本文件里另写一遍，不引用 gen-library.mjs 或 predicates.js。
//   1) 每个情况：参考公式的逆 = 情况；页面 setup 与之逐块相同；页面公式在“情况固定、其余块随机”的多种完整状态上执行，
//      检查本步目标达成与保持条件（F2L：十字与其余三槽；OLL：F2L；PLL：只动顶层；CMLL：两侧 1×2×3 块）。
//   2) 各集合独立枚举全部情况（按 AUF 归类），确认页面情况两两不同、覆盖全部；参考编号与情况一一对应且与页面一致。
//   3) 层先法演示、LSE 例子：逐条/逐小步复算目标。
// 用法：node tools/verify-library.mjs [reference-cases.json] [每个情况的随机背景数，默认 40]
import { cube3x3x3 } from "cubing/puzzles";
import { KPattern, KTransformation } from "cubing/kpuzzle";
import { Alg } from "cubing/alg";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";

const refPath = process.argv[2] || new URL("../../out/trainer-20261022/reference-cases.json", import.meta.url).pathname;
const N_BG = Number(process.argv[3] || 40);
const kp = await cube3x3x3.kpuzzle();
// LIB 环境变量只用于“故意改坏数据”的自测，确认本工具确实能发现错误
const libBytes = readFileSync(process.env.LIB || new URL("../src/data/library.json", import.meta.url));
const lib = JSON.parse(libBytes.toString("utf8"));
const refs = JSON.parse(readFileSync(refPath, "utf8"));

// ---------- 随机数（固定种子，可复现） ----------
let seed = 0x2026_1022;
const rnd = (n) => { seed = (seed + 0x6d2b79f5) | 0; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n); };
const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = rnd(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };

// ---------- KPattern 工具 ----------
const solvedPat = kp.defaultPattern();
const dataOf = (p) => JSON.parse(JSON.stringify(p.patternData));
const pat = (d) => new KPattern(kp, d);
const run = (p, text) => (text && text.trim() ? p.applyAlg(text) : p);
const sameData = (a, b) => ["EDGES", "CORNERS"].every((o) => a[o].pieces.join() === b[o].pieces.join() && a[o].orientation.join() === b[o].orientation.join()) && a.CENTERS.pieces.join() === b.CENTERS.pieces.join();
const inv = (text) => new Alg(text).invert().toString();
// 24 种整体朝向：找一个让 6 个中心回到原位的整体转动（只是换观察角度）
const ROTS = ["", "y", "y2", "y'"].flatMap((a) => ["", "x", "x2", "x'", "z", "z'"].map((b) => [a, b].filter(Boolean).join(" ")));
function normalize(p) {
  for (const r of ROTS) { const q = run(p, r); if (q.patternData.CENTERS.pieces.every((x, i) => x === i)) return { p: q, rot: r }; }
  throw new Error("中心无法通过整体转动归位");
}

// ---------- 目标判定（本文件独立实现） ----------
const eOk = (d, i) => d.EDGES.pieces[i] === i && d.EDGES.orientation[i] === 0;
const cOk = (d, i) => d.CORNERS.pieces[i] === i && d.CORNERS.orientation[i] === 0;
const ctrOk = (d) => d.CENTERS.pieces.every((x, i) => x === i);
const all = (d, es, cs) => es.every((i) => eOk(d, i)) && cs.every((i) => cOk(d, i));
const CROSS = [4, 5, 6, 7];
const SLOT = { FR: [8, 4], FL: [9, 5], BR: [10, 7], BL: [11, 6] }; // [棱, 角]
const crossOk = (d) => ctrOk(d) && all(d, CROSS, []);
const slotOk = (d, k) => eOk(d, SLOT[k][0]) && cOk(d, SLOT[k][1]);
const f2lOk = (d) => crossOk(d) && ["FR", "FL", "BR", "BL"].every((k) => slotOk(d, k));
const llOriented = (d) => [0, 1, 2, 3].every((i) => d.EDGES.orientation[i] === 0 && d.CORNERS.orientation[i] === 0);
const isSolved = (d) => f2lOk(d) && all(d, [0, 1, 2, 3], [0, 1, 2, 3]);
const blocksOk = (d) => d.CENTERS.pieces[1] === 1 && d.CENTERS.pieces[3] === 3 && all(d, [7, 9, 11, 5, 8, 10], [5, 6, 4, 7]);
const uCornersOk = (d) => all(d, [], [0, 1, 2, 3]);

// ---------- 背景随机化 ----------
// freeC / freeE：可以随意重排的“位置”列表（这些位置上的块互相交换）；orient：是否同时随机朝向。
// 合法性：角扭转和 ≡ 0 (mod 3)，棱翻转和为偶，且角、棱、中心的置换奇偶满足 角 + 棱 + 中心 ≡ 0 (mod 2)。
const parity = (perm) => { const seen = new Array(perm.length).fill(false); let s = 0; for (let i = 0; i < perm.length; i++) { if (seen[i]) continue; let j = i, len = 0; while (!seen[j]) { seen[j] = true; j = perm[j]; len++; } s += len - 1; } return s % 2; };
function randomize(d0, { freeC = [], freeE = [], orient = true }) {
  const d = JSON.parse(JSON.stringify(d0));
  const C = d.CORNERS, E = d.EDGES;
  const cp = shuffle(freeC.map((p) => C.pieces[p])), ep = shuffle(freeE.map((p) => E.pieces[p]));
  freeC.forEach((p, i) => { C.pieces[p] = cp[i]; }); freeE.forEach((p, i) => { E.pieces[p] = ep[i]; });
  if (orient) {
    freeC.forEach((p) => { C.orientation[p] = rnd(3); });
    freeE.forEach((p) => { E.orientation[p] = rnd(2); });
    const tw = C.orientation.reduce((a, b) => a + b, 0) % 3;
    if (tw && freeC.length) { const p = freeC[freeC.length - 1]; C.orientation[p] = (C.orientation[p] + 3 - tw) % 3; }
    const fl = E.orientation.reduce((a, b) => a + b, 0) % 2;
    if (fl && freeE.length) { const p = freeE[freeE.length - 1]; E.orientation[p] ^= 1; }
  }
  const want = (parity(C.pieces) + parity(d.CENTERS.pieces)) % 2;
  if (parity(E.pieces) !== want) {
    if (freeE.length >= 2) { const [a, b] = freeE; [E.pieces[a], E.pieces[b]] = [E.pieces[b], E.pieces[a]]; if (!orient) { /* 朝向按位置保留 */ } }
    else if (freeC.length >= 2) { const [a, b] = freeC; [C.pieces[a], C.pieces[b]] = [C.pieces[b], C.pieces[a]]; }
    else throw new Error("无法修正奇偶");
  }
  // 自检：合法状态（cubing.js 能把它当正常魔方处理；扭转、翻转、奇偶都满足）
  if (C.orientation.reduce((a, b) => a + b, 0) % 3 || E.orientation.reduce((a, b) => a + b, 0) % 2) throw new Error("朝向和不合法");
  if ((parity(C.pieces) + parity(E.pieces) + parity(d.CENTERS.pieces)) % 2) throw new Error("奇偶不合法");
  return d;
}
const posOfPiece = (arr, piece) => arr.indexOf(piece);

// ---------- 情况归类（本文件独立实现：用 cubing.js 的 U 转动数据作用在“位置 + 朝向”上） ----------
const Ut = kp.moveToTransformation("U").transformationData;
// KPuzzle 语义：新位置 i 上的块来自旧位置 perm[i]，朝向加 delta[i]
const moveCode = (orbit, mod) => { const t = Ut[orbit]; const f = new Map(); for (let n = 0; n < t.permutation.length; n++) for (let o = 0; o < mod; o++) f.set(`${t.permutation[n]}:${o}`, `${n}:${(o + t.orientationDelta[n]) % mod}`); return (code) => f.get(code); };
const uEdge = moveCode("EDGES", 2), uCorner = moveCode("CORNERS", 3);
const codeE = (d, piece) => { const p = posOfPiece(d.EDGES.pieces, piece); return `${p}:${d.EDGES.orientation[p]}`; };
const codeC = (d, piece) => { const p = posOfPiece(d.CORNERS.pieces, piece); return `${p}:${d.CORNERS.orientation[p]}`; };
function f2lClass(d) {
  let c = codeC(d, 4), e = codeE(d, 8); const ks = [];
  for (let k = 0; k < 4; k++) { ks.push(`${c}|${e}`); c = uCorner(c); e = uEdge(e); }
  return ks.sort()[0];
}
const AUF = ["", "U", "U2", "U'"];
function ollClass(d) { return AUF.map((a) => { const x = run(pat(d), a).patternData; return [0, 1, 2, 3].map((i) => x.CORNERS.orientation[i]).join("") + "/" + [0, 1, 2, 3].map((i) => x.EDGES.orientation[i]).join(""); }).sort()[0]; }
// 顶层归类：枚举 U^a · X · U^b（X = 从还原态到该状态的变换），取最小键
function llClassDirect(d, keyFn) {
  const X = transformationFromData(d);
  const ks = [];
  for (const a of AUF) for (const b of AUF) ks.push(keyFn(solvedPat.applyTransformation(kp.algToTransformation(a).applyTransformation(X).applyTransformation(kp.algToTransformation(b))).patternData));
  return ks.sort()[0];
}
// 还原态的块编号 = 位置编号，所以 patternData 本身就给出“从还原态出发”的变换
function transformationFromData(d) {
  const td = JSON.parse(JSON.stringify(kp.identityTransformation().transformationData));
  for (const o of ["EDGES", "CORNERS", "CENTERS"]) { td[o].permutation = d[o].pieces.slice(); td[o].orientationDelta = d[o].orientation.slice(); }
  const t = new KTransformation(kp, td);
  if (!sameData(solvedPat.applyTransformation(t).patternData, d)) throw new Error("变换构造错误");
  return t;
}
const pllKey = (x) => `${[0, 1, 2, 3].map((i) => x.CORNERS.pieces[i]).join("")}/${[0, 1, 2, 3].map((i) => x.EDGES.pieces[i]).join("")}`;
const cmllKey = (x) => `${[0, 1, 2, 3].map((i) => x.CORNERS.pieces[i]).join("")}/${[0, 1, 2, 3].map((i) => x.CORNERS.orientation[i]).join("")}`;

// ---------- 情况状态 ----------
// 该编号的情况：公式 A 的净整体转向为 N 时，情况 = N · A⁻¹（这样 A 执行完正好是“还原 + 整体转了 N”）。
// N 用 24 种整体朝向逐一试出：只有 N 正确时，N · A⁻¹ 的 6 个中心都在原位。这里不使用页面数据里的标注。
function refCase(alg) {
  for (const r of ROTS) { const p = run(run(solvedPat, r), inv(alg)); if (p.patternData.CENTERS.pieces.every((x, i) => x === i)) return { d: dataOf(p), net: r }; }
  throw new Error(`无法从 ${alg} 推出情况`);
}
const refCaseData = (alg) => refCase(alg).d;
// 执行公式后再撤掉它自己的净整体转向（只是换回原来的观察角度），得到可直接判定的状态
const applyCase = (d, alg, net) => run(run(pat(d), alg), net ? inv(net) : "").patternData;

const report = {
  generatedAt: new Date().toISOString(), tool: "tools/verify-library.mjs（cubing.js KPuzzle 独立复算）", backgroundsPerCase: N_BG,
  librarySha256: createHash("sha256").update(libBytes).digest("hex"), referenceSha256: createHash("sha256").update(readFileSync(refPath)).digest("hex"),
  sets: {}, lbl: [], lse: [], failures: [],
};
const failures = report.failures;
const bad = (msg) => { failures.push(msg); console.log("✗", msg); };

// 每个集合：情况的“自由块”与目标
const SETS = {
  F2L: {
    pre: (d) => crossOk(d) && ["FL", "BR", "BL"].every((k) => slotOk(d, k)) && !slotOk(d, "FR"),
    done: f2lOk,
    free: (d) => ({ freeC: [0, 1, 2, 3, 4].filter((p) => d.CORNERS.pieces[p] <= 3), freeE: [0, 1, 2, 3, 8].filter((p) => d.EDGES.pieces[p] <= 3), orient: true }),
    keep: "十字 + 其余三槽保持，前右槽完成（= 前两层完成）",
  },
  OLL: {
    pre: (d) => f2lOk(d) && !llOriented(d),
    done: (d) => f2lOk(d) && llOriented(d),
    free: () => ({ freeC: [0, 1, 2, 3], freeE: [0, 1, 2, 3], orient: false }),
    keep: "前两层保持，顶面全黄",
  },
  PLL: {
    pre: (d) => f2lOk(d) && llOriented(d) && !isSolved(d),
    done: isSolved,
    free: null,
    keep: "前两层保持，整体还原",
  },
  CMLL: {
    pre: (d) => blocksOk(d) && !AUF.some((a) => uCornersOk(run(pat(d), a).patternData)),
    done: (d) => blocksOk(d) && uCornersOk(d),
    free: () => ({ freeC: [], freeE: [0, 1, 2, 3, 4, 6], orient: true, mSlice: true }),
    keep: "两侧 1×2×3 块（含左右中心）保持，顶层四角对好",
  },
};

// OLL：顶层置换全部 288 种（奇偶一致）逐一执行，而不是随机抽样
const perms4 = []; (function gen(a, rest) { if (!rest.length) { perms4.push(a); return; } rest.forEach((x, i) => gen([...a, x], rest.filter((_, j) => j !== i))); })([], [0, 1, 2, 3]);

for (const set of ["F2L", "OLL", "PLL", "CMLL"]) {
  const S = SETS[set];
  const cases = lib[set];
  const rs = { cases: cases.length, statesChecked: 0, setupMatchesReference: 0, goalOk: 0, classes: 0, refBijection: false };
  const refOf = new Map(refs.filter((r) => r.set === set).map((r) => [r.id, r]));
  for (const c of cases) {
    const r = refOf.get(c.id);
    if (!r) { bad(`${set} ${c.id}：参考文件里没有这个编号`); continue; }
    if (r.alg !== c.alg) bad(`${set} ${c.id}：页面公式与参考首条写法不同（${c.alg} ≠ ${r.alg}）`);
    const { d: d0, net } = refCase(r.alg);
    if (!run(run(solvedPat, c.netRot || ""), inv(net)).patternData.CENTERS.pieces.every((x, i) => x === i)) bad(`${set} ${c.id}：净整体转向 ${net || "无"} 与页面标注（${c.netRot || "无"}）不一致`);
    const page = dataOf(run(solvedPat, c.setup.join(" ")));
    if (sameData(d0, page)) rs.setupMatchesReference++; else bad(`${set} ${c.id}：页面 setup 状态 ≠ 参考公式之逆`);
    if (!S.pre(d0)) bad(`${set} ${c.id}：情况不满足前置条件`);
    // 背景集合
    const states = [d0];
    if (set === "OLL") {
      for (const pc of perms4) for (const pe of perms4) {
        if (parity(pc) !== parity(pe)) continue;
        const d = JSON.parse(JSON.stringify(d0));
        pc.forEach((src, i) => { d.CORNERS.pieces[i] = d0.CORNERS.pieces[src]; });
        pe.forEach((src, i) => { d.EDGES.pieces[i] = d0.EDGES.pieces[src]; });
        states.push(d);
      }
    } else if (S.free) {
      for (let k = 0; k < N_BG; k++) {
        let base = d0;
        const f = S.free(d0);
        if (f.mSlice) base = dataOf(run(pat(d0), ["", "M", "M2", "M'"][rnd(4)]));
        states.push(randomize(base, f));
      }
    }
    let ok = 0;
    for (const d of states) {
      rs.statesChecked++;
      if (!S.pre(d)) { bad(`${set} ${c.id}：背景状态不满足前置条件`); continue; }
      const after = applyCase(d, c.alg, net);
      if (S.done(after)) ok++;
      else { bad(`${set} ${c.id}：在某个背景状态上执行后未达成目标（${S.keep}）`); break; }
    }
    if (ok === states.length) rs.goalOk++;
  }
  report.sets[set] = rs;
}

// ---------- 独立枚举全部情况，检查覆盖、两两不同、编号映射 ----------
function enumerate(set) {
  const classes = new Map();
  const add = (key) => { classes.set(key, (classes.get(key) || 0) + 1); };
  if (set === "F2L") {
    for (const cp of [0, 1, 2, 3, 4]) for (let co = 0; co < 3; co++) for (const ep of [0, 1, 2, 3, 8]) for (let eo = 0; eo < 2; eo++) {
      if (cp === 4 && co === 0 && ep === 8 && eo === 0) continue;
      let c = `${cp}:${co}`, e = `${ep}:${eo}`; const ks = [];
      for (let k = 0; k < 4; k++) { ks.push(`${c}|${e}`); c = uCorner(c); e = uEdge(e); }
      add(ks.sort()[0]);
    }
  } else if (set === "OLL") {
    for (let c = 0; c < 27; c++) for (let e = 0; e < 8; e++) {
      const co = [c % 3, ((c / 3) | 0) % 3, ((c / 9) | 0) % 3]; co.push((6 - co[0] - co[1] - co[2]) % 3);
      const eo = [e & 1, (e >> 1) & 1, (e >> 2) & 1]; eo.push((eo[0] + eo[1] + eo[2]) % 2);
      if (co.every((x) => !x) && eo.every((x) => !x)) continue;
      const d = dataOf(solvedPat); co.forEach((x, i) => { d.CORNERS.orientation[i] = x; }); eo.forEach((x, i) => { d.EDGES.orientation[i] = x; });
      add(ollClass(d));
    }
  } else if (set === "PLL") {
    const solvedKey = llClassDirect(dataOf(solvedPat), pllKey);
    for (const pc of perms4) for (const pe of perms4) {
      if (parity(pc) !== parity(pe)) continue;
      const d = dataOf(solvedPat); pc.forEach((x, i) => { d.CORNERS.pieces[i] = x; }); pe.forEach((x, i) => { d.EDGES.pieces[i] = x; });
      const k = llClassDirect(d, pllKey); if (k !== solvedKey) add(k);
    }
  } else if (set === "CMLL") {
    const solvedKey = llClassDirect(dataOf(solvedPat), cmllKey);
    for (const pc of perms4) for (let c = 0; c < 27; c++) {
      const co = [c % 3, ((c / 3) | 0) % 3, ((c / 9) | 0) % 3]; co.push((6 - co[0] - co[1] - co[2]) % 3);
      const d = dataOf(solvedPat); pc.forEach((x, i) => { d.CORNERS.pieces[i] = x; }); co.forEach((x, i) => { d.CORNERS.orientation[i] = x; });
      // 角的奇偶由棱补齐（CMLL 不关心棱）
      if (parity(pc)) { [d.EDGES.pieces[0], d.EDGES.pieces[2]] = [d.EDGES.pieces[2], d.EDGES.pieces[0]]; }
      const k = llClassDirect(d, cmllKey); if (k !== solvedKey) add(k);
    }
  }
  return classes;
}
const classOf = { F2L: f2lClass, OLL: ollClass, PLL: (d) => llClassDirect(d, pllKey), CMLL: (d) => llClassDirect(d, cmllKey) };
const EXPECT = { F2L: 41, OLL: 57, PLL: 21, CMLL: 42 };
for (const set of ["F2L", "OLL", "PLL", "CMLL"]) {
  const all = enumerate(set);
  const rs = report.sets[set];
  rs.classes = all.size;
  if (all.size !== EXPECT[set]) bad(`${set}：独立枚举得到 ${all.size} 类，应为 ${EXPECT[set]}`);
  const pageCls = new Map();
  for (const c of lib[set]) {
    const k = classOf[set](dataOf(run(solvedPat, c.setup.join(" "))));
    if (!all.has(k)) bad(`${set} ${c.id}：不在独立枚举的情况集合中`);
    if (pageCls.has(k)) bad(`${set} ${c.id} 与 ${pageCls.get(k)} 是同一情况`);
    pageCls.set(k, c.id);
  }
  const refCls = new Map();
  for (const r of refs.filter((x) => x.set === set)) {
    const k = classOf[set](refCaseData(r.alg));
    if (refCls.has(k)) bad(`${set} 参考 ${r.id} 与 ${refCls.get(k)} 是同一情况`);
    refCls.set(k, r.id);
    if (pageCls.get(k) !== r.id) bad(`${set} 参考 ${r.id} 的情况在页面上标为 ${pageCls.get(k)}`);
  }
  rs.pageCoversAll = pageCls.size === all.size && [...all.keys()].every((k) => pageCls.has(k));
  rs.refBijection = refCls.size === all.size && [...refCls.entries()].every(([k, id]) => pageCls.get(k) === id);
  if (!rs.pageCoversAll) bad(`${set}：页面情况没有覆盖全部 ${all.size} 类`);
  if (!rs.refBijection) bad(`${set}：参考编号与情况不是一一对应`);
}

// ---------- 层先法演示 ----------
const LBL_RULE = {
  "corner": { free: (d) => ({ freeC: [0, 1, 2, 3, 4].filter((p) => d.CORNERS.pieces[p] <= 3), freeE: [0, 1, 2, 3].filter((p) => d.EDGES.pieces[p] <= 3), orient: true }), done: (d, b) => crossOk(d) && cOk(d, 4) && [5, 6, 7].every((p) => d.CORNERS.pieces[p] === b.CORNERS.pieces[p] && d.CORNERS.orientation[p] === b.CORNERS.orientation[p]) },
  "edge-right": { free: (d) => ({ freeC: [0, 1, 2, 3], freeE: [0, 1, 2, 3].filter((p) => d.EDGES.pieces[p] <= 3), orient: true }), done: (d) => crossOk(d) && all(d, [], [4, 5, 6, 7]) && eOk(d, 8) },
  "edge-left": { free: (d) => ({ freeC: [0, 1, 2, 3], freeE: [0, 1, 2, 3].filter((p) => d.EDGES.pieces[p] <= 3), orient: true }), done: (d) => crossOk(d) && all(d, [], [4, 5, 6, 7]) && eOk(d, 9) },
  "yellow-cross": { free: () => ({ freeC: [0, 1, 2, 3], freeE: [], orient: true }), permE: true, done: (d) => f2lOk(d) && [0, 1, 2, 3].every((i) => d.EDGES.orientation[i] === 0) },
  "sune": { free: () => ({ freeC: [], freeE: [], orient: false }), permC: true, permE: true, done: (d) => f2lOk(d) && llOriented(d) },
  "corner-cycle": { free: () => ({ freeC: [], freeE: [], orient: false }), permE: true, done: (d) => f2lOk(d) && llOriented(d) && uCornersOk(d) },
  "edge-cycle-a": { free: null, done: isSolved },
  "edge-cycle-b": { free: null, done: isSolved },
};
for (const x of lib.LBL) {
  const rule = LBL_RULE[x.id.startsWith("corner-") && x.id !== "corner-cycle" ? "corner" : x.id];
  if (!rule) { bad(`层先法 ${x.id}：没有验算规则`); continue; }
  const d0 = dataOf(run(solvedPat, x.setup.join(" ")));
  const algText = x.moves.join(" ");
  // 演示状态本身：执行后整体还原（演示用的情况就是“公式之逆”）
  const exact = normalize(run(pat(d0), algText)).p.patternData;
  if (!isSolved(exact)) bad(`层先法 ${x.id}：演示状态执行后没有还原`);
  const states = [d0];
  for (let k = 0; k < N_BG; k++) {
    let d = rule.free ? randomize(d0, rule.free(d0)) : null;
    if (!d) break;
    if (rule.permC || rule.permE) {
      const pc = rule.permC ? perms4[rnd(24)] : [0, 1, 2, 3];
      let pe = rule.permE ? perms4[rnd(24)] : [0, 1, 2, 3];
      if (parity(pc) !== parity(pe)) pe = [pe[1], pe[0], pe[2], pe[3]];
      const src = JSON.parse(JSON.stringify(d));
      pc.forEach((s, i) => { d.CORNERS.pieces[i] = src.CORNERS.pieces[s]; });
      pe.forEach((s, i) => { d.EDGES.pieces[i] = src.EDGES.pieces[s]; });
      if ((parity(d.CORNERS.pieces) + parity(d.EDGES.pieces)) % 2) bad(`层先法 ${x.id}：背景奇偶错误`);
    }
    states.push(d);
  }
  let ok = 0;
  for (const d of states) { const after = normalize(run(pat(d), algText)).p.patternData; if (rule.done(after, d)) ok++; else { bad(`层先法 ${x.id}：某个背景状态执行后未达成本步目标`); break; } }
  report.lbl.push({ id: x.id, alg: x.alg, reps: x.reps || 1, states: states.length, ok: ok === states.length });
}

// ---------- LSE 例子：逐小步 ----------
function mAligned(d) { for (const m of ["", "M", "M2", "M'"]) { const x = run(pat(d), m).patternData; if (x.CENTERS.pieces[0] === 0) return x; } return null; }
const LSE_E = [0, 1, 2, 3, 4, 6];
for (const x of lib.LSE) {
  let p = run(solvedPat, x.setup.join(" "));
  const d0 = p.patternData;
  const bad0 = (() => { const a = mAligned(d0); return LSE_E.filter((i) => a.EDGES.orientation[i] !== 0).length; })();
  const res = { id: x.id, badEdges: bad0, stages: [] };
  if (bad0 !== x.bad) bad(`LSE ${x.id}：坏棱数 ${bad0} ≠ 标注 ${x.bad}`);
  if (!(blocksOk(d0) && AUF.some((a) => uCornersOk(run(pat(d0), a).patternData)))) bad(`LSE ${x.id}：起始状态不是“两块 + CMLL 完成”`);
  for (const st of x.stages) {
    p = run(p, st.moves.join(" "));
    const d = p.patternData, a = mAligned(d);
    const eo = !!a && LSE_E.every((i) => a.EDGES.orientation[i] === 0);
    const cornersAuf = AUF.some((u) => uCornersOk(run(pat(d), u).patternData));
    const ok = st.id === "4a" ? blocksOk(d) && cornersAuf && eo
      : st.id === "4b" ? blocksOk(d) && uCornersOk(d) && eo && eOk(a, 1) && eOk(a, 3)
      : isSolved(d);
    res.stages.push({ id: st.id, moves: st.moves.length, ok });
    if (!ok) bad(`LSE ${x.id} ${st.id}：小步目标未达成`);
  }
  report.lse.push(res);
}

const total = Object.values(report.sets).reduce((n, r) => n + r.statesChecked, 0);
report.summary = { standardCases: Object.values(report.sets).reduce((n, r) => n + r.cases, 0), statesChecked: total, failures: failures.length };
mkdirSync(new URL("../reports/", import.meta.url), { recursive: true });
// 自测（LIB 指向改坏的数据）时不覆盖正式报告
writeFileSync(process.env.REPORT || new URL("../reports/verify-library.json", import.meta.url), JSON.stringify(report, null, 1));
for (const [k, r] of Object.entries(report.sets)) console.log(k, JSON.stringify(r));
console.log("LBL", report.lbl.map((x) => `${x.id}:${x.ok ? "ok" : "FAIL"}(${x.states})`).join(" "));
console.log("LSE", report.lse.map((x) => `${x.id}:${x.stages.map((s) => s.id + (s.ok ? "✓" : "✗")).join("")}`).join(" "));
console.log(`共检查 ${total} 个完整状态；失败 ${failures.length}`);
process.exit(failures.length ? 1 : 0);
