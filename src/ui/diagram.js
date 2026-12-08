// 顶层小图（俯视）：U 面 3×3 加四周侧面一排，按真实状态着色。
// mode：oll（只看黄色朝向）、pll（全部颜色）、cmll（只看角块）
import { GeoCube, FACE_COLOR, FACE_NORMAL, mulMV } from "../render/geometry.js";

const GREY = "#2b3242";
export function llDiagram(moveNames, mode = "pll") {
  const geo = new GeoCube().applyAll(moveNames);
  // 收集 U 层每个小块的贴纸：位置 + 朝向面 → 原始颜色面
  const cell = {}; // key "x,z,face"
  for (const c of geo.cubies) {
    if (c.pos[1] !== 1) continue;
    for (const f of c.piece.faces) {
      const n = mulMV(c.rot, FACE_NORMAL[f]);
      const face = Object.keys(FACE_NORMAL).find((k) => FACE_NORMAL[k].every((v, i) => v === n[i]));
      cell[`${c.pos[0]},${c.pos[2]},${face}`] = { f, type: c.piece.type };
    }
  }
  const color = (k) => {
    const x = cell[k];
    if (!x) return GREY;
    if (mode === "oll") return x.f === "U" ? FACE_COLOR.U : GREY;
    if (mode === "cmll" && x.type === "edge") return GREY;
    return FACE_COLOR[x.f];
  };
  const S = 22, G = 3, side = 7, off = side + G;
  const W = off * 2 + S * 3 + G * 2;
  let svg = `<svg viewBox="0 0 ${W} ${W}" width="${W}" height="${W}" role="img" aria-label="顶层俯视图" class="ll-diagram">`;
  // U 面：x 从左到右 -1..1，z 从后到前 -1..1（图上方 = 后）
  for (let zi = 0; zi < 3; zi++) for (let xi = 0; xi < 3; xi++) {
    const x = xi - 1, z = zi - 1;
    svg += `<rect x="${off + xi * (S + G)}" y="${off + zi * (S + G)}" width="${S}" height="${S}" rx="4" fill="${color(`${x},${z},U`)}"/>`;
  }
  for (let i = 0; i < 3; i++) {
    const a = off + i * (S + G);
    svg += `<rect x="${a}" y="0" width="${S}" height="${side}" rx="2" fill="${color(`${i - 1},-1,B`)}"/>`;
    svg += `<rect x="${a}" y="${W - side}" width="${S}" height="${side}" rx="2" fill="${color(`${i - 1},1,F`)}"/>`;
    svg += `<rect x="0" y="${a}" width="${side}" height="${S}" rx="2" fill="${color(`-1,${i - 1},L`)}"/>`;
    svg += `<rect x="${W - side}" y="${a}" width="${side}" height="${S}" rx="2" fill="${color(`1,${i - 1},R`)}"/>`;
  }
  return svg + "</svg>";
}

// 立体小图（等轴测）：从右前上方看 U、F、R 三个面，按真实状态着色。
// show：要着色的块（键如 "E8"、"C4"、"Z2"），其余块的贴纸画成灰色；null = 全部着色。
// 投影：屏幕 x = (x - z) / √2，屏幕 y（向下）= (x + z - 2y) / √6。
const ISO_FACES = { U: { axis: 1, t: [0, 2] }, F: { axis: 2, t: [0, 1] }, R: { axis: 0, t: [1, 2] } };
export function isoDiagram(moveNames, { show = null, label = "立体小图" } = {}) {
  const geo = new GeoCube().applyAll(moveNames);
  const proj = (p) => [(p[0] - p[2]) / Math.SQRT2, (p[0] + p[2] - 2 * p[1]) / Math.sqrt(6)];
  const polys = [];
  for (const c of geo.cubies) {
    for (const f of c.piece.faces) {
      const n = mulMV(c.rot, FACE_NORMAL[f]);
      const face = Object.keys(ISO_FACES).find((k) => FACE_NORMAL[k].every((v, i) => v === n[i]));
      if (!face) continue;
      const { axis, t } = ISO_FACES[face];
      const center = c.pos.map((v, i) => (i === axis ? v * 1.5 : v));
      const h = 0.43;
      const corner = (a, b) => { const p = center.slice(); p[t[0]] += a * h; p[t[1]] += b * h; return proj(p); };
      const pts = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
      polys.push({ pts, fill: !show || show.has(c.piece.key) ? FACE_COLOR[f] : GREY });
    }
  }
  const S = 30; // 1 个小块边长 = S 像素
  const pad = 4;
  const all = polys.flatMap((p) => p.pts);
  const minX = Math.min(...all.map((p) => p[0])), maxX = Math.max(...all.map((p) => p[0]));
  const minY = Math.min(...all.map((p) => p[1])), maxY = Math.max(...all.map((p) => p[1]));
  const W = (maxX - minX) * S + pad * 2, H = (maxY - minY) * S + pad * 2;
  const fmt = (v) => Math.round(v * 10) / 10;
  let svg = `<svg viewBox="0 0 ${fmt(W)} ${fmt(H)}" width="${fmt(W)}" height="${fmt(H)}" role="img" aria-label="${label}" class="iso-diagram">`;
  for (const p of polys) {
    const d = p.pts.map(([x, y]) => `${fmt((x - minX) * S + pad)},${fmt((y - minY) * S + pad)}`).join(" ");
    svg += `<polygon points="${d}" fill="${p.fill}" stroke="${p.fill}" stroke-width="2.4" stroke-linejoin="round"/>`;
  }
  return svg + "</svg>";
}

// 展开图：顶面在中间，四个侧面向外翻开（每个侧面离顶面最近的一行是顶层，最外一行是底层）；底面不画。
// 前面在下方、右面在右边，与 3D 画面的默认朝向一致。show 规则同上。
export function netDiagram(moveNames, { show = null, label = "展开图" } = {}) {
  const geo = new GeoCube().applyAll(moveNames);
  const cells = [];
  for (const c of geo.cubies) {
    for (const f of c.piece.faces) {
      const n = mulMV(c.rot, FACE_NORMAL[f]);
      const face = Object.keys(FACE_NORMAL).find((k) => FACE_NORMAL[k].every((v, i) => v === n[i]));
      const [x, y, z] = c.pos;
      const at = { U: [x + 4, z + 4], F: [x + 4, 7 - y], B: [x + 4, 1 + y], R: [7 - y, z + 4], L: [1 + y, z + 4] }[face];
      if (!at) continue;
      cells.push({ col: at[0], row: at[1], fill: !show || show.has(c.piece.key) ? FACE_COLOR[f] : GREY });
    }
  }
  const S = 12, G = 2, B = 4; // 贴纸边长、贴纸间距、面与面之间额外留的缝
  const at = (i) => i * (S + G) + Math.floor(i / 3) * B;
  const W = at(8) + S;
  let svg = `<svg viewBox="0 0 ${W} ${W}" width="${W}" height="${W}" role="img" aria-label="${label}" class="net-diagram">`;
  for (const c of cells) svg += `<rect x="${at(c.col)}" y="${at(c.row)}" width="${S}" height="${S}" rx="2.5" fill="${c.fill}"/>`;
  return svg + "</svg>";
}
