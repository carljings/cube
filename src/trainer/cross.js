// 十字训练的计算部分（浏览器与 Node 共用，不碰 DOM）。
// 十字 = 白色在底（D），4 条白棱归位且朝向正确、侧面颜色对齐中心；只用 18 个面转动，步数按 HTM 计（90° 与 180° 都算 1 步）。
import { CubeState, simplifyNames, invertNames } from "../solver/core.js";
import { buildTable, makeMovePruner } from "../solver/search.js";

export const CROSS_EDGES = [4, 5, 6, 7];
export const EDGE_LABEL = { 4: "白绿棱", 5: "白橙棱", 6: "白蓝棱", 7: "白红棱" };
export const EDGE_POS_LABEL = ["顶层前", "顶层右", "顶层后", "顶层左", "底层前", "底层右", "底层后", "底层左", "中层右前", "中层左前", "中层右后", "中层左后"];
export const CORNER_POS_LABEL = ["顶层右前", "顶层右后", "顶层左后", "顶层左前", "底层右前", "底层左前", "底层左后", "底层右后"];
// 槽位：角块、棱块编号；把该槽转到右前所需的整体转动；对照右前槽时棱块朝向是否要翻一下（见 f2lClassForSlot）
export const SLOT_INFO = {
  FR: { c: 4, e: 8, name: "右前", colors: "绿橙", toFR: [], flipE: 0 },
  FL: { c: 5, e: 9, name: "左前", colors: "绿红", toFR: ["y'"], flipE: 1 },
  BR: { c: 7, e: 10, name: "右后", colors: "蓝橙", toFR: ["y"], flipE: 1 },
  BL: { c: 6, e: 11, name: "左后", colors: "蓝红", toFR: ["y2"], flipE: 0 },
};
export const SLOT_KEYS = ["FR", "FL", "BR", "BL"];
const FACE18 = ["U", "D", "L", "R", "F", "B"].flatMap((f) => [f, f + "2", f + "'"]);

export function makeCrossTrainer(core) {
  const face18 = FACE18.map((n) => core.idx(n));
  const table = buildTable(core, CROSS_EDGES, [], face18);
  const allow = makeMovePruner(core, face18);
  const idxOfCodes = (c) => c[0] + 24 * (c[1] + 24 * (c[2] + 24 * c[3]));
  const codesOf = (st) => CROSS_EDGES.map((p) => st.edgeCodeOf(p));
  const dist = (st) => table.dist[idxOfCodes(codesOf(st))];
  const stateOf = (names) => CubeState.solved().applyAll(core, core.parse(names));

  // 全部最短解（规范顺序：同一面不连写，相对面只按固定先后），超过 cap 条只计数到 cap。
  // 排序：B 面转动少的在前（实拧时后面不好看），其余按字典序；primary 取第一条，alternatives 取不同起手的其余几条。
  function optimal(st, { cap = 5000, alts = 4 } = {}) {
    const d0 = dist(st);
    const sols = [];
    const path = [];
    let truncated = false;
    const walk = (codes, d, prev) => {
      if (sols.length >= cap) { truncated = true; return; }
      if (d === 0) { sols.push(path.slice()); return; }
      const row = allow[prev];
      for (let j = 0; j < face18.length; j++) {
        if (!row[j]) continue;
        const m = face18[j];
        const nc = codes.map((c) => core.eCode[m][c]);
        if (table.dist[idxOfCodes(nc)] !== d - 1) continue;
        path.push(FACE18[j]);
        walk(nc, d - 1, j);
        path.pop();
        if (sols.length >= cap) { truncated = true; return; }
      }
    };
    walk(codesOf(st), d0, face18.length);
    const score = (s) => s.filter((n) => n[0] === "B").length;
    const ranked = sols.map((s, i) => ({ s, i, b: score(s) })).sort((a, b) => a.b - b.b || a.i - b.i).map((x) => x.s);
    const primary = ranked[0] || [];
    const alternatives = [];
    const firsts = new Set([primary[0]]);
    for (const s of ranked) {
      if (alternatives.length >= alts) break;
      if (!s.length || firsts.has(s[0])) continue;
      firsts.add(s[0]);
      alternatives.push(s);
    }
    return { length: d0, primary, alternatives, count: sols.length, truncated };
  }

  // 评判任意方案：按实际状态判定（不比对字符串）。返回每条白棱的状态与整体结论。
  function grade(st, names) {
    const simp = simplifyNames(names);
    const t = st.clone().applyAll(core, core.parse(names));
    const edges = CROSS_EDGES.map((p) => {
      const code = t.edgeCodeOf(p), pos = code >> 1, ori = code & 1;
      const status = pos === p ? (ori === 0 ? "ok" : "flipped") : "misplaced";
      return { piece: p, label: EDGE_LABEL[p], status, pos, where: EDGE_POS_LABEL[pos] };
    });
    const done = edges.every((e) => e.status === "ok");
    // 四条白棱都在底层且白色朝下、只差一个 D 层转动：提示“十字成形但没对齐中心”
    let dOffset = null;
    if (!done) {
      for (const [k, mv] of [[1, "D"], [2, "D2"], [3, "D'"]]) {
        const u = t.clone().applyAll(core, core.parse([mv]));
        if (CROSS_EDGES.every((p) => u.edgeOk(p))) { dOffset = mv; break; }
      }
    }
    const best = dist(st);
    return { inputCount: names.length, moves: simp.length, simplified: simp, edges, done, dOffset, best, extra: done ? simp.length - best : null, after: t };
  }

  return { table, dist, optimal, grade, stateOf, face18: FACE18 };
}

// ---------- F2L 组：位置描述、与公式库 F2L 情况的对应 ----------
const FACE_WORD = { U: "上", D: "下", F: "前", B: "后", R: "右", L: "左" };
const CORNER_NAMES = ["UFR", "URB", "UBL", "ULF", "DRF", "DFL", "DLB", "DBR"];
const EDGE_NAMES = ["UF", "UR", "UB", "UL", "DF", "DR", "DB", "DL", "FR", "FL", "BR", "BL"];
// 角块白色贴纸朝哪一面（与 cubing.js 朝向约定一致：朝向 k 表示白色在位置名的第 (3-k)%3 个面）
const whiteFace = (code) => CORNER_NAMES[(code / 3) | 0][(3 - (code % 3)) % 3];
export function pairCodes(st, slot) { const s = SLOT_INFO[slot]; return { cc: st.cornerCodeOf(s.c), ec: st.edgeCodeOf(s.e) }; }
export function describePair(st, slot) {
  const s = SLOT_INFO[slot];
  const { cc, ec } = pairCodes(st, slot);
  const cPos = (cc / 3) | 0, ePos = ec >> 1;
  const solved = cc === s.c * 3 && ec === s.e * 2;
  if (solved) return { text: "这组已经在槽里配好（已完成）", solved: true, corner: "已归位", edge: "已归位" };
  const corner = `${CORNER_POS_LABEL[cPos]}，白色朝${FACE_WORD[whiteFace(cc)]}`;
  // 棱块：说“哪种颜色朝哪”更直观——用该组棱块的第一张贴纸（前/后色）在哪一面
  const firstColor = { FR: "绿", FL: "绿", BR: "蓝", BL: "蓝" }[slot];
  const edgeFace = EDGE_NAMES[ePos][ec & 1];
  const edge = `${EDGE_POS_LABEL[ePos]}，${firstColor}色朝${FACE_WORD[edgeFace]}`;
  const where = cPos >= 4 ? (cPos === s.c ? "角在本槽" : "角卡在别的槽") : "角在顶层";
  const whereE = ePos >= 8 ? (ePos === s.e ? "棱在本槽" : "棱卡在别的槽") : "棱在顶层";
  return { text: `角：${corner}；棱：${edge}`, corner, edge, where, whereE, solved: false };
}
// 把某个槽“转到右前”后，按公式库 F2L 的归类键（与 tools/gen-library.mjs 的 f2lClassOf 相同：前置 AUF 四种取最小）计算
export function f2lClassForSlot(core, st, slot) {
  const s = SLOT_INFO[slot];
  const t = s.toFR.length ? st.clone().applyAll(core, core.parse(s.toFR)) : st;
  let cc = t.cornerCodeOf(s.c), ec = t.edgeCodeOf(s.e) ^ s.flipE;
  const u = core.idx("U");
  const ks = [];
  for (let n = 0; n < 4; n++) { ks.push(`${cc},${ec}`); cc = core.cCode[u][cc]; ec = core.eCode[u][ec]; }
  return ks.sort()[0];
}
// 只有“角、棱都在顶层或本槽”才是标准 F2L 41 种之一
export function f2lCaseForSlot(core, st, slot, f2lCases) {
  const s = SLOT_INFO[slot];
  const { cc, ec } = pairCodes(st, slot);
  const cPos = (cc / 3) | 0, ePos = ec >> 1;
  if (cc === s.c * 3 && ec === s.e * 2) return { solved: true };
  if (!((cPos < 4 || cPos === s.c) && (ePos < 4 || ePos === s.e))) return { stuck: true };
  const key = f2lClassForSlot(core, st, slot);
  const hit = f2lCases.find((c) => c.cls === key);
  return hit ? { id: hit.id, group: hit.group } : { unknown: true };
}

// ---------- 跟踪一组：选择题 ----------
// 选项都是真实状态（不同转动序列之后的魔方）：正确项 = 打乱 + 题目给出的十字；
// 干扰项 = 十字开始前、少做最后一步、某一步方向做反、顶层差一个 U 等。只比较这一组的角、棱代码，图不同才算不同选项。
// 只出“角、棱都在顶层或本槽”的题：展开图能看清这一组的位置与朝向，也正好是标准 F2L 情况。
export function pairInView(st, slot) {
  const s = SLOT_INFO[slot];
  const { cc, ec } = pairCodes(st, slot);
  const cPos = (cc / 3) | 0, ePos = ec >> 1;
  return (cPos < 4 || cPos === s.c) && (ePos < 4 || ePos === s.e);
}
export function buildPairQuestion(core, scramble, cross, slot, rand = Math.random) {
  const stOf = (names) => CubeState.solved().applyAll(core, core.parse(names));
  const keyOf = (st) => { const { cc, ec } = pairCodes(st, slot); return `${cc},${ec}`; };
  const truth = [...scramble, ...cross];
  const after = stOf(truth);
  if (!pairInView(after, slot)) return null;
  const last = cross.length - 1;
  const cands = [
    { moves: scramble.slice(), why: "这是十字开始前的位置：做十字的转动也会带动这一组。" },
    ...(cross.length ? [
      { moves: [...scramble, ...cross.slice(0, last)], why: "少算了十字的最后一步。" },
      { moves: [...scramble, ...cross.slice(0, last), ...invertNames([cross[last]])], why: "十字的最后一步方向算反了。" },
    ] : []),
    ...cross.slice(0, last).map((_, i) => ({ moves: [...scramble, ...cross.slice(0, i), ...invertNames([cross[i]]), ...cross.slice(i + 1)], why: `十字的第 ${i + 1} 步方向算反了。` })),
    ...["U", "U'", "U2"].map((a) => ({ moves: [...truth, a], why: "位置差了一个顶层转动。" })),
  ];
  const seen = new Set([keyOf(after)]);
  const wrong = [];
  for (const c of cands) {
    const s = stOf(c.moves);
    if (!pairInView(s, slot)) continue;
    const k = keyOf(s);
    if (seen.has(k)) continue;
    seen.add(k);
    wrong.push({ ...c, key: k, correct: false });
    if (wrong.length === 3) break;
  }
  if (wrong.length < 3) return null;
  const options = [{ moves: truth, key: keyOf(after), correct: true, why: "" }, ...wrong];
  for (let i = options.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [options[i], options[j]] = [options[j], options[i]]; }
  return { slot, options, answer: options.findIndex((o) => o.correct), after };
}
// 十字之后接着做这一组：转到右前 → 调整顶层 → 公式库里这个情况的公式 → 整体转回。逐一试 4 种顶层调整，按状态确认。
export function pairFollowUp(core, scramble, cross, slot, f2lCases) {
  const s = SLOT_INFO[slot];
  const base = CubeState.solved().applyAll(core, core.parse([...scramble, ...cross]));
  const hit = f2lCaseForSlot(core, base, slot, f2lCases);
  if (!hit.id) return null;
  const c = f2lCases.find((x) => x.id === hit.id);
  const back = [...invertNames(c.netRot ? c.netRot.split(" ") : []), ...invertNames(s.toFR)];
  for (const a of [[], ["U"], ["U2"], ["U'"]]) {
    const t = base.clone().applyAll(core, core.parse([...s.toFR, ...a, ...c.names, ...back]));
    if (t.centersOk() && CROSS_EDGES.every((p) => t.edgeOk(p)) && t.cornerOk(s.c) && t.edgeOk(s.e)) return { id: c.id, alg: c.alg, toFR: s.toFR, auf: a, names: c.names, back };
  }
  return null;
}

// ---------- 扩展十字：按状态评判任意方案 ----------
export function evalXCross(core, st, names) {
  const t = st.clone().applyAll(core, core.parse(names));
  const cross = CROSS_EDGES.every((p) => t.edgeOk(p));
  const slots = SLOT_KEYS.filter((k) => t.cornerOk(SLOT_INFO[k].c) && t.edgeOk(SLOT_INFO[k].e));
  const simplified = simplifyNames(names);
  return { cross, slots, moves: simplified.length, simplified };
}
