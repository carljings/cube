// 纯几何模型：26 个小块的整数坐标与整数旋转矩阵。渲染器用它决定“哪一层转、绕哪根轴、转多少”，
// 并在每次动画结束后用它把小块摆回精确位置（不累计浮点误差）。
// 坐标：x = R(+1)/L(-1)，y = U(+1)/D(-1)，z = F(+1)/B(-1)。

import { EDGE_NAMES, CORNER_NAMES, CENTER_NAMES } from "../solver/core.js";

export const FACE_NORMAL = { U: [0, 1, 0], D: [0, -1, 0], R: [1, 0, 0], L: [-1, 0, 0], F: [0, 0, 1], B: [0, 0, -1] };
// 配色（黄顶、白底、绿前、蓝后、橙右、红左）
export const FACE_COLOR = { U: "#ffd23f", D: "#f4f6fb", F: "#16b46c", B: "#1f6fe0", R: "#ff7a1a", L: "#e1322f" };

const posOf = (name) => {
  const p = [0, 0, 0];
  for (const f of name) { const n = FACE_NORMAL[f]; p[0] += n[0]; p[1] += n[1]; p[2] += n[2]; }
  return p;
};
// 每个小块：类型、编号、家位置、贴纸所在的面（家朝向下）
export const PIECES = [
  ...EDGE_NAMES.map((n, i) => ({ key: `E${i}`, type: "edge", index: i, name: n, home: posOf(n), faces: n.split("") })),
  ...CORNER_NAMES.map((n, i) => ({ key: `C${i}`, type: "corner", index: i, name: n, home: posOf(n), faces: n.split("") })),
  ...CENTER_NAMES.map((n, i) => ({ key: `Z${i}`, type: "center", index: i, name: n, home: posOf(n), faces: [n] })),
];

// 转动规格：轴（0=x,1=y,2=z）、参与的层坐标、单位角（右手定则下的弧度倍数，-1 表示绕正轴顺时针 90°）
const SPEC = {
  R: [0, [1], -1], L: [0, [-1], 1], M: [0, [0], 1], r: [0, [0, 1], -1], l: [0, [-1, 0], 1], x: [0, [-1, 0, 1], -1],
  U: [1, [1], -1], D: [1, [-1], 1], E: [1, [0], 1], u: [1, [0, 1], -1], d: [1, [-1, 0], 1], y: [1, [-1, 0, 1], -1],
  F: [2, [1], -1], B: [2, [-1], 1], S: [2, [0], -1], f: [2, [0, 1], -1], b: [2, [-1, 0], 1], z: [2, [-1, 0, 1], -1],
};
export function moveSpec(name) {
  const fam = name[0];
  const suf = name.slice(1);
  const amt = suf === "" ? 1 : suf === "2" ? 2 : suf === "'" ? -1 : NaN;
  const s = SPEC[fam];
  if (!s || Number.isNaN(amt)) throw new Error(`无法识别的转动：${name}`);
  return { axis: s[0], layers: s[1], quarter: s[2] * amt }; // quarter: 以 90° 为单位的有符号角度
}

// 绕坐标轴旋转 q 个 90°（右手定则）的整数矩阵
export function rotMatrix(axis, q) {
  q = ((q % 4) + 4) % 4;
  const c = [1, 0, -1, 0][q], s = [0, 1, 0, -1][q];
  if (axis === 0) return [[1, 0, 0], [0, c, -s], [0, s, c]];
  if (axis === 1) return [[c, 0, s], [0, 1, 0], [-s, 0, c]];
  return [[c, -s, 0], [s, c, 0], [0, 0, 1]];
}
export const mulMV = (m, v) => [0, 1, 2].map((i) => m[i][0] * v[0] + m[i][1] * v[1] + m[i][2] * v[2]);
export const mulMM = (a, b) => [0, 1, 2].map((i) => [0, 1, 2].map((j) => a[i][0] * b[0][j] + a[i][1] * b[1][j] + a[i][2] * b[2][j]));
const I3 = () => [[1, 0, 0], [0, 1, 0], [0, 0, 1]];

export class GeoCube {
  constructor() { this.reset(); }
  reset() {
    this.cubies = PIECES.map((p) => ({ piece: p, pos: p.home.slice(), rot: I3() }));
    return this;
  }
  inLayer(c, spec) { return spec.layers.includes(c.pos[spec.axis]); }
  apply(name) {
    const spec = moveSpec(name);
    const R = rotMatrix(spec.axis, spec.quarter);
    for (const c of this.cubies) {
      if (!this.inLayer(c, spec)) continue;
      c.pos = mulMV(R, c.pos);
      c.rot = mulMM(R, c.rot);
    }
    return this;
  }
  applyAll(names) { for (const n of names) this.apply(n); return this; }
  // 当前每个“位置”上的颜色：返回 {posKey+faceLetter: 原家面字母}
  facelets() {
    const out = {};
    for (const c of this.cubies) {
      for (const f of c.piece.faces) {
        const n = mulMV(c.rot, FACE_NORMAL[f]);
        const face = Object.keys(FACE_NORMAL).find((k) => FACE_NORMAL[k].every((v, i) => v === n[i]));
        out[`${c.pos.join(",")}:${face}`] = f;
      }
    }
    return out;
  }
}

// 把几何模型换算成 cubing.js KPuzzle 的 patternData（块编号 + 朝向）。
// 朝向规则与 cubing.js 一致（由 tools/test-geometry.mjs 对照验证）：
//   棱：块的第一张贴纸落在位置名第一面上 → 0，否则 1；
//   角：块的第一张贴纸（U/D 色）落在位置名的第 k 个面上 → 朝向 (3-k) mod 3（cubing.js 的扭转方向）。
const posName = (pos, names) => names.findIndex((n) => posOf(n).every((v, i) => v === pos[i]));
export function geoToPattern(geo) {
  const ep = new Array(12), eo = new Array(12), cp = new Array(8), co = new Array(8), zp = new Array(6);
  for (const c of geo.cubies) {
    const p = c.piece;
    const firstSticker = mulMV(c.rot, FACE_NORMAL[p.faces[0]]);
    const faceAt = Object.keys(FACE_NORMAL).find((k) => FACE_NORMAL[k].every((v, i) => v === firstSticker[i]));
    if (p.type === "edge") {
      const i = posName(c.pos, EDGE_NAMES);
      ep[i] = p.index; eo[i] = EDGE_NAMES[i][0] === faceAt ? 0 : 1;
    } else if (p.type === "corner") {
      const i = posName(c.pos, CORNER_NAMES);
      cp[i] = p.index; co[i] = (3 - CORNER_NAMES[i].indexOf(faceAt)) % 3;
    } else {
      const i = posName(c.pos, CENTER_NAMES);
      zp[i] = p.index;
    }
  }
  return { ep, eo, cp, co, zp };
}

// 测试用：由“块 + 世界坐标位置 + 第一张贴纸的世界法线”换算 patternData（规则同 geoToPattern）
export function placementToPattern(list) {
  const ep = new Array(12), eo = new Array(12), cp = new Array(8), co = new Array(8), zp = new Array(6);
  for (const { piece: p, pos, firstNormal } of list) {
    const faceAt = Object.keys(FACE_NORMAL).find((k) => FACE_NORMAL[k].every((v, i) => v === firstNormal[i]));
    if (p.type === "edge") { const i = posName(pos, EDGE_NAMES); ep[i] = p.index; eo[i] = EDGE_NAMES[i][0] === faceAt ? 0 : 1; }
    else if (p.type === "corner") { const i = posName(pos, CORNER_NAMES); cp[i] = p.index; co[i] = (3 - CORNER_NAMES[i].indexOf(faceAt)) % 3; }
    else { const i = posName(pos, CENTER_NAMES); zp[i] = p.index; }
  }
  return { ep, eo, cp, co, zp };
}
