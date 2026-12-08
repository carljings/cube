import { cube3x3x3 } from "cubing/puzzles";
import { Alg } from "cubing/alg";
import { CubeView } from "./render/cube3d.js";
import { CubeCore, CubeState, invertNames, simplifyNames } from "./solver/core.js";
import { makeVerifier } from "./solver/verify.js";
import { slotsOk } from "./solver/predicates.js";
import { METHODS, MOVE_DESC, LIB_SETS, LIB_GROUP_ZH, LIB_TEXT, LIB_FINE, TRAINER_TEXT } from "./content/text.js";
import { llDiagram, isoDiagram, netDiagram } from "./ui/diagram.js";
import { makeCrossTrainer, buildPairQuestion, pairFollowUp, pairInView, describePair, f2lCaseForSlot, evalXCross, SLOT_INFO, SLOT_KEYS, EDGE_POS_LABEL } from "./trainer/cross.js";
import { PIECES, placementToPattern } from "./render/geometry.js";
import EXAMPLES from "./data/examples.json";
import STATS from "./data/stats.json";

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const METHOD_KEYS = ["lbl", "cfop", "roux"];
const SPEED_MS = { 0.5: 720, 1: 380, 2: 200, 4: 105 };
const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const app = {
  mode: "example", method: "cfop", exampleIndex: 0,
  source: null, // { kind, scramble: string[], label }
  results: {}, // method → { res, check, ms }
  flat: [], stageBounds: [], stepBounds: [], pos: 0,
  playing: false, speed: 1,
  opts: { highlight: true, follow: true, pauseAtStage: true },
  free: { moves: [] },
  core: null, verifier: null, kp: null,
  userMovedCamera: false,
  touched: false, // 示例刚打开、尚未操作时，展示完整配色的打乱魔方与默认视角
  // 公式库与十字训练：当前装进播放器的“演示程序”（起始状态 + 若干段转动），与示例/求解的 source、results 互不干扰
  prog: null,
  lib: { method: "cfop", set: "F2L", group: "all", id: null },
  tr: null,
};

// ---------------------------------------------------------------- 3D
const viewport = $("#viewport");
let view;
try {
  view = new CubeView(viewport, { onUserOrbit: () => { app.userMovedCamera = true; } });
  $("#loading").hidden = true;
} catch (err) {
  $("#loading").textContent = "当前浏览器无法创建 WebGL 3D 画面。请换用较新的浏览器，或开启硬件加速。";
  throw err;
}
// 便于自动化测试读取状态（不含任何敏感信息）：checkRender 从实际 3D 网格反推状态，与 cubing.js 数据算出的状态逐块比对
window.__cube = {
  app, view,
  checkRender() {
    const ms = view.debugMeshState();
    const list = PIECES.map((p) => ({ piece: p, pos: ms[p.key].pos, firstNormal: ms[p.key].faces[p.faces[0]] }));
    const fromMesh = placementToPattern(list);
    const names = app.mode === "free" ? app.free.moves : movesUpTo(app.pos);
    const s = CubeState.solved().applyAll(app.core, app.core.parse(names));
    const want = { ep: Array.from(s.ep), eo: Array.from(s.eo), cp: Array.from(s.cp), co: Array.from(s.co), zp: Array.from(s.zp) };
    return { same: JSON.stringify(fromMesh) === JSON.stringify(want), fromMesh, want, moves: names.length };
  },
};

// ---------------------------------------------------------------- 方法 / 示例选择器
$("#methods").innerHTML = METHOD_KEYS.map((k) => `
  <button type="button" role="tab" data-method="${k}" aria-selected="false">
    <b>${METHODS[k].name}</b><span>${METHODS[k].short === METHODS[k].name ? METHODS[k].tag : METHODS[k].short + " · " + METHODS[k].tag}</span>
  </button>`).join("");
$("#example-picker").innerHTML = EXAMPLES.map((e, i) => `<button type="button" role="tab" data-example="${i}" aria-selected="false">示例 ${i + 1}</button>`).join("");

// ---------------------------------------------------------------- 时间线数据
function flattenStages(stages) {
  app.flat = []; app.stageBounds = []; app.stepBounds = [];
  stages.forEach((st, si) => {
    const s0 = app.flat.length;
    st.steps.forEach((step, ti) => {
      const t0 = app.flat.length;
      step.moves.forEach((name) => app.flat.push({ name, si, ti }));
      app.stepBounds.push({ si, ti, start: t0, end: app.flat.length });
    });
    app.stageBounds.push({ si, id: st.id, start: s0, end: app.flat.length });
  });
}
function loadResult(method) {
  const r = app.results[method];
  app.method = method;
  document.body.dataset.method = method;
  if (!r) { flattenStages([]); app.pos = 0; return; }
  flattenStages(r.res.stages);
}
const PROG_MODES = new Set(["library", "trainer"]);
const progMode = () => PROG_MODES.has(app.mode);
const startMoves = () => (progMode() ? (app.prog ? app.prog.setup : []) : app.source ? app.source.scramble : []);
const movesUpTo = (k) => [...startMoves(), ...app.flat.slice(0, k).map((m) => m.name)];
function stageAt(pos) {
  const b = app.stageBounds;
  if (!b.length) return null;
  for (const x of b) if (pos < x.end) return x;
  return b[b.length - 1];
}
function stepAt(pos) {
  const b = app.stepBounds.filter((x) => x.end > x.start);
  for (const x of b) if (pos < x.end) return x;
  return b[b.length - 1] || null;
}
const justCompletedStage = (pos) => app.stageBounds.find((x) => x.end === pos && x.end > x.start && pos > 0) || null;

// ---------------------------------------------------------------- 着色集合
const KEYS = { cross: ["E4", "E5", "E6", "E7"], dc: ["C4", "C5", "C6", "C7"], mid: ["E8", "E9", "E10", "E11"], centers: ["Z0", "Z1", "Z2", "Z3", "Z4", "Z5"] };
const SHOW = {
  cross: new Set([...KEYS.cross, ...KEYS.centers]),
  firstLayer: new Set([...KEYS.cross, ...KEYS.dc, ...KEYS.centers]),
  f2l: new Set([...KEYS.cross, ...KEYS.dc, ...KEYS.mid, ...KEYS.centers]),
  fb: new Set(["E7", "E9", "E11", "C5", "C6", "Z1"]),
  sb: new Set(["E7", "E9", "E11", "C5", "C6", "Z1", "E5", "E8", "E10", "C4", "C7", "Z3"]),
  cmll: new Set(["E7", "E9", "E11", "C5", "C6", "Z1", "E5", "E8", "E10", "C4", "C7", "Z3", "C0", "C1", "C2", "C3"]),
  all: null,
};
function applyStickering() {
  if (app.mode === "free") { view.setStickering(null, null); return; }
  if (progMode()) {
    const p = app.prog;
    if (!p) { view.setStickering(null, null); return; }
    if (p.cover) { view.setStickering(new Set(), null); return; } // 观察时间到：整个魔方遮成灰色
    const st = stageAt(app.pos);
    const focus = st && p.stages[st.si].focus !== undefined ? p.stages[st.si].focus : p.focus;
    const live = app.pos < app.flat.length || !app.flat.length;
    view.setStickering(app.opts.highlight ? p.show : null, app.opts.highlight && live && focus ? focus : null);
    return;
  }
  const r = app.results[app.method];
  if (!r || !app.flat.length || (!app.touched && app.pos === 0)) { view.setStickering(null, null); return; }
  const st = stageAt(app.pos);
  const stage = r.res.stages[st.si];
  const meta = METHODS[app.method].stages[stage.id];
  const done = justCompletedStage(app.pos);
  const visible = app.opts.highlight && !(app.pos === app.flat.length) ? SHOW[meta.show] : null;
  const step = stepAt(app.pos);
  const sObj = step ? r.res.stages[step.si].steps[step.ti] : null;
  const focus = app.opts.highlight && sObj && app.pos < app.flat.length && !done ? new Set([...sObj.focus.e.map((i) => "E" + i), ...sObj.focus.c.map((i) => "C" + i)]) : null;
  view.setStickering(visible, focus);
}

// ---------------------------------------------------------------- 播放
const dur = () => (reduceMotion ? 1 : SPEED_MS[app.speed]);
async function stepForward() {
  app.touched = true;
  if (app.pos >= app.flat.length) return;
  const name = app.flat[app.pos].name;
  app.pos++;
  render();
  await view.animate(name, dur());
}
async function stepBack() {
  app.touched = true;
  if (app.pos <= 0) return;
  app.pos--;
  const name = invertNames([app.flat[app.pos].name])[0];
  render();
  await view.animate(name, dur());
}
function seek(k, { user = true } = {}) {
  pause();
  if (user) app.touched = true;
  app.pos = Math.max(0, Math.min(app.flat.length, k));
  view.setMoves(movesUpTo(app.pos));
  render();
}
async function play() {
  if (app.playing || !app.flat.length) return;
  if (app.pos >= app.flat.length) seek(0);
  app.playing = true;
  render();
  // 公式库 / 训练里“整体转动（只换观察方向）”的段落不单独停：它前后都直接接着播
  const aside = (si) => progMode() && app.prog && app.prog.stages[si] && app.prog.stages[si].aside;
  while (app.playing && app.pos < app.flat.length) {
    await stepForward();
    const done = justCompletedStage(app.pos);
    if (app.opts.pauseAtStage && done && app.pos < app.flat.length && !aside(done.si) && !aside(done.si + 1)) break;
    if (app.speed >= 2) await new Promise((r) => setTimeout(r, 10));
  }
  app.playing = false;
  render();
}
function pause() { app.playing = false; }

// ---------------------------------------------------------------- 渲染面板
let lastStageForCam = null;
function render() {
  const r = app.results[app.method];
  const m = METHODS[app.method];
  $$("#methods [data-method]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.method === app.method)));
  $("#method-summary").textContent = m.summary;
  $("#hud-method").innerHTML = `${esc(m.name)}${m.short !== m.name ? `<span class="long"> · ${esc(m.short)}</span>` : ""}`;
  document.body.classList.toggle("is-playing", app.playing);
  $("#btn-play").setAttribute("aria-label", app.playing ? "暂停" : "播放");

  if (app.mode === "free") { renderFree(); return; }
  if (progMode()) { renderProgram(); return; }
  if (!r) {
    $("#stage-list").innerHTML = app.pendingMsg ? `<li class="stage-empty">${esc(app.pendingMsg)}</li>` : "";
    $("#hud-stage").textContent = "等待求解";
    $("#hud-move").textContent = "·";
    $("#hud-move-desc").textContent = "拖动魔方可旋转视角";
    $("#progress-text").textContent = "0 / 0";
    $("#verify-box").innerHTML = "";
    $("#timeline").innerHTML = "";
    $("#hud-done").hidden = true;
    applyStickering();
    return;
  }
  const total = app.flat.length;
  const st = stageAt(app.pos);
  const stage = r.res.stages[st.si];
  const meta = m.stages[stage.id];
  const done = justCompletedStage(app.pos);
  const finished = app.pos === total;

  // HUD
  $("#hud-stage").innerHTML = finished ? "已还原" : `${st.si + 1}/${r.res.stages.length} · <span class="long">${esc(meta.title)}</span><span class="short">${esc(meta.short)}</span>`;
  const nextMove = app.pos < total ? app.flat[app.pos].name : null;
  const lastMove = app.pos > 0 ? app.flat[app.pos - 1].name : null;
  const showMove = app.playing ? lastMove : nextMove;
  $("#hud-move").textContent = showMove || (finished ? "✓" : "·");
  $("#hud-move-desc").textContent = showMove ? (app.playing ? "" : "下一步 · ") + MOVE_DESC(showMove) : finished ? `共 ${total} 步，全部还原` : "";
  const hd = $("#hud-done");
  if (done && !app.playing) {
    const dm = m.stages[r.res.stages[done.si].id];
    const chk = r.check && r.check.stages[done.si];
    const key = `${app.method}:${done.si}:${app.source && app.source.id}`;
    if (hd.dataset.key !== key) {
      hd.dataset.key = key;
      hd.innerHTML = `<b>✓ ${esc(dm.title)}</b><span>${chk && chk.ok ? "目标已由 cubing.js 复核" : "阶段完成"}</span>`;
      hd.hidden = false;
      hd.classList.remove("is-leaving");
      void hd.offsetWidth;
      clearTimeout(hd._t);
      hd._t = setTimeout(() => { hd.classList.add("is-leaving"); hd._t = setTimeout(() => { hd.hidden = true; }, 450); }, 2800);
    }
  } else { hd.hidden = true; hd.dataset.key = ""; clearTimeout(hd._t); }
  $("#progress-text").textContent = `${app.pos} / ${total}`;

  // 阶段列表
  const step = stepAt(app.pos);
  $("#stage-list").innerHTML = r.res.stages.map((s, i) => {
    const b = app.stageBounds[i];
    const sm = m.stages[s.id];
    const state = finished || i < st.si ? "done" : i === st.si ? "current" : "todo";
    const isCur = i === st.si && !finished;
    const chk = r.check && r.check.stages[i];
    let inner = "";
    if (isCur) {
      inner += `<div class="stage-body"><p><em>目标</em>${esc(sm.goal)}</p><p><em>做法</em>${esc(sm.how)}</p>`;
      inner += `<ol class="steps">${s.steps.map((x, ti) => {
        const sb = app.stepBounds.find((y) => y.si === i && y.ti === ti);
        const cur = step && step.si === i && step.ti === ti;
        const moved = sb.end > sb.start;
        const chips = x.moves.map((mv, k) => {
          const gi = sb.start + k;
          const cls = gi < app.pos ? "done" : gi === app.pos ? "next" : "";
          return `<button type="button" class="mv ${cls}" data-seek="${gi + 1}" title="跳到这一步之后">${esc(mv)}</button>`;
        }).join("");
        const diag = x.llPattern || (s.id === "pll" && x.llPerm) ? `<div class="diag" aria-hidden="true">${llDiagram(movesUpTo(sb.start), s.id === "oll" ? "oll" : s.id === "cmll" ? "cmll" : "pll")}</div>` : "";
        return `<li class="step ${cur ? "is-current" : ""} ${moved ? "" : "is-skip"}">
          <button type="button" class="step-head" data-seek="${sb.start}"><span class="step-label">${esc(x.label)}</span><span class="step-n">${moved ? x.moves.length + " 步" : "跳过"}</span></button>
          ${cur ? `${x.detail ? `<p class="step-detail">${esc(x.detail)}</p>` : ""}${x.alg ? `<p class="step-alg">公式 <code>${esc(x.alg)}</code>${x.reps > 1 ? ` × ${x.reps}` : ""}</p>` : ""}${diag}<div class="chips">${chips}</div>` : ""}
        </li>`;
      }).join("")}</ol></div>`;
    }
    // 序号处的 ✓ 只表示“当前播放已走过这个阶段”；解法是否验算通过统一放在下方复核框里，避免两种含义混淆
    return `<li class="stage stage-${state} ${isCur ? "is-open" : ""}">
      <button type="button" class="stage-head" data-seek="${b.start}" aria-expanded="${isCur}">
        <span class="stage-no">${state === "done" ? "✓" : i + 1}</span>
        <span class="stage-name">${esc(sm.title)}</span>
        <span class="stage-meta">${s.moveCount} 步${chk && !chk.ok ? ' <i class="bad" title="cubing.js 复核未通过">✗</i>' : ""}</span>
      </button>${inner}</li>`;
  }).join("");

  // 时间线
  renderTimeline(`${app.method}:${total}:${app.source && app.source.id}`, (si) => (si < 0 ? "" : m.stages[r.res.stages[si].id].short), st.si, finished);

  // 复核信息
  renderVerify(r);
  renderFullSolution(r);
  applyStickering();

  // 镜头跟随
  const camKey = finished || !app.touched ? "home" : meta.cam;
  if (app.opts.follow && lastStageForCam !== `${app.method}:${st.si}:${finished}:${app.touched}`) {
    lastStageForCam = `${app.method}:${st.si}:${finished}:${app.touched}`;
    if (!app.userMovedCamera) view.look(camKey);
  }
}

// 时间线：每个非空阶段一段，宽度按步数；key 变了才重建
function renderTimeline(key, labelOf, curSi, finished) {
  const tl = $("#timeline");
  const total = app.flat.length;
  tl.setAttribute("aria-valuemax", String(total));
  tl.setAttribute("aria-valuenow", String(app.pos));
  tl.setAttribute("aria-valuetext", `第 ${app.pos} 步，共 ${total} 步`);
  if (!tl.dataset.built || tl.dataset.built !== key) {
    tl.dataset.built = key;
    tl.innerHTML = total ? `<div class="tl-track">${app.stageBounds.filter((b) => b.end > b.start).map((b) =>
      `<div class="tl-seg" style="flex:${b.end - b.start}" data-si="${b.si}"><span>${esc(labelOf(b.si))}</span></div>`).join("")}</div><div class="tl-head" id="tl-head"></div>`
      : `<div class="tl-track"><div class="tl-seg tl-empty" style="flex:1"><span>${esc(labelOf(-1))}</span></div></div>`;
  }
  $$(".tl-seg[data-si]", tl).forEach((el) => {
    const b = app.stageBounds[Number(el.dataset.si)];
    el.classList.toggle("is-cur", b.si === curSi && !finished);
    el.classList.toggle("is-done", app.pos >= b.end);
    el.style.setProperty("--fill", `${Math.max(0, Math.min(1, (app.pos - b.start) / (b.end - b.start))) * 100}%`);
  });
  const head = $("#tl-head");
  if (head) head.style.left = `${total ? (app.pos / total) * 100 : 0}%`;
}

// 公式库 / 十字训练：播放器部分（HUD、整段公式条、时间线、着色）。讲解面板由各自模式刷新。
function loadProgram(prog) {
  pause();
  app.prog = prog;
  flattenStages(prog.stages);
  lastStageForCam = null;
  app.userMovedCamera = false;
  if (app.opts.follow) view.look(prog.cam || "home");
  seek(0, { user: false });
}
function renderProgram() {
  const p = app.prog;
  const total = app.flat.length;
  const finished = total > 0 && app.pos >= total;
  const hd = $("#hud-done");
  if (!p) {
    $("#hud-method").textContent = app.mode === "library" ? "公式库" : "十字训练";
    $("#hud-stage").textContent = "加载中";
    $("#hud-alg").innerHTML = "";
    $("#hud-move").textContent = "·";
    $("#hud-move-desc").textContent = "";
    $("#progress-text").textContent = "0 / 0";
    $("#timeline").innerHTML = ""; $("#timeline").dataset.built = "";
    hd.hidden = true;
    applyStickering();
    return;
  }
  const st = stageAt(app.pos);
  $("#hud-method").textContent = p.chip;
  $("#hud-stage").innerHTML = p.hudStage ? p.hudStage(st ? st.si : -1, finished) : esc(p.title);
  // 整段公式条：已做的变暗，下一步高亮；段与段之间留缝
  $("#hud-alg").innerHTML = app.stageBounds.filter((b) => b.end > b.start).map((b) =>
    `<span class="ha-seg${p.stages[b.si].aside ? " is-aside" : ""}">${app.flat.slice(b.start, b.end).map((x, k) => {
      const gi = b.start + k;
      return `<i class="${gi < app.pos ? "done" : gi === app.pos ? "next" : ""}">${esc(x.name)}</i>`;
    }).join("")}</span>`).join("");
  const nextMove = app.pos < total ? app.flat[app.pos].name : null;
  const lastMove = app.pos > 0 ? app.flat[app.pos - 1].name : null;
  const showMove = app.playing ? lastMove : nextMove;
  $("#hud-move").textContent = showMove || (finished ? "✓" : "·");
  $("#hud-move-desc").textContent = p.cover ? "观察时间到，魔方已遮住" : showMove ? (app.playing ? "" : "下一步 · ") + MOVE_DESC(showMove) : finished ? p.doneText || "完成" : p.idleText || "拖动魔方可旋转视角";
  // 段落完成提示（与示例模式同一个浮层）
  const done = justCompletedStage(app.pos);
  if (done && !app.playing && (finished || !p.stages[done.si].aside)) {
    const key = `prog:${p.id}:${done.si}`;
    if (hd.dataset.key !== key) {
      hd.dataset.key = key;
      const last = done.end === total;
      const title = last ? p.doneText || "完成" : p.stages[done.si].title;
      const sub = !last ? "这一段完成" : p.doneSub || (p.check ? (p.check.ok ? "目标已由 cubing.js 复核" : "cubing.js 复核未通过") : "这一段完成");
      hd.innerHTML = `<b>✓ ${esc(title)}</b><span>${esc(sub)}</span>`;
      hd.hidden = false;
      hd.classList.remove("is-leaving");
      void hd.offsetWidth;
      clearTimeout(hd._t);
      hd._t = setTimeout(() => { hd.classList.add("is-leaving"); hd._t = setTimeout(() => { hd.hidden = true; }, 450); }, 2800);
    }
  } else { hd.hidden = true; hd.dataset.key = ""; clearTimeout(hd._t); }
  $("#progress-text").textContent = `${app.pos} / ${total}`;
  renderTimeline(`prog:${p.id}:${total}`, (si) => (si < 0 ? p.emptyText || "还没有要播放的转动" : p.stages[si].short), st ? st.si : -1, finished);
  applyStickering();
  if (app.mode === "library") libSyncChips();
  else trSyncChips();
}

// 两行分开说：上行是“当前播放到哪了”（随播放变化），下行是“整套解法是否验算通过”（与播放进度无关）
function renderVerify(r) {
  const src = app.source;
  const n = r.res.stages.length;
  const total = app.flat.length;
  const passed = r.check ? r.check.stages.filter((x) => x.ok).length : 0;
  const ok = r.check && r.check.ok;
  const finished = app.pos >= total;
  const now = app.pos === 0 ? "还没开始，魔方是打乱状态" : finished ? `${n}/${n} 个阶段走完，魔方已还原` : `已走完 ${app.stageBounds.filter((b) => b.end <= app.pos).length}/${n} 个阶段`;
  const proof = !r.check ? "cubing.js 复核模块没有加载成功，这套解法暂未验算" : ok ? `cubing.js 从打乱开始重算这 ${r.res.total} 步：${n} 个阶段目标依次达成，终点还原` : `cubing.js 重算：${passed}/${n} 个阶段目标达成${r.check.solved ? "，终点还原" : "，终点未还原"}`;
  const kind = src.kind === "example" ? "示例（构建时生成并复核；本页加载时再次复核）" : src.kind === "free" ? "通用求解 · 打乱来自自由探索" : "通用求解 · 浏览器内实时计算";
  $("#verify-box").innerHTML = `
    <div class="verify-now ${finished ? "is-done" : ""}"><b>${finished ? "✓ " : ""}播放进度</b><span>第 ${app.pos}/${total} 步 · ${now}</span></div>
    <div class="verify-row ${!r.check ? "" : ok ? "is-ok" : "is-bad"}"><b>${!r.check ? "解法尚未复核" : ok ? "✓ 整套解法已验算" : "✗ 解法复核未通过"}</b><span>${proof}</span></div>
    <p class="verify-meta">${esc(kind)} · 本解法 ${r.res.total} 步${r.ms != null ? ` · 计算 ${r.ms < 10 ? r.ms.toFixed(1) : Math.round(r.ms)} ms` : ""}</p>
    <p class="verify-scr">打乱：<code>${esc(src.scramble.join(" ") || "（无）")}</code></p>`;
}
function renderFullSolution(r) {
  const m = METHODS[app.method];
  let gi = 0;
  $("#moves-all").innerHTML = r.res.stages.map((s) => {
    const chips = s.steps.flatMap((x) => x.moves).map((mv) => { gi++; return `<button type="button" class="mv ${gi <= app.pos ? "done" : ""}" data-seek="${gi}">${esc(mv)}</button>`; }).join("");
    return `<div class="moves-stage"><span>${esc(m.stages[s.id].short)}</span>${chips || '<i class="skip">跳过</i>'}</div>`;
  }).join("");
  const alg = r.res.stages.map((s) => `${s.steps.flatMap((x) => x.moves).join(" ")} // ${m.stages[s.id].short}`).join("\n");
  const url = `https://alpha.twizzle.net/edit/?puzzle=3x3x3&setup-alg=${encodeURIComponent("z2 " + app.source.scramble.join(" "))}&alg=${encodeURIComponent(alg)}`;
  $("#twizzle-link").href = url;
}

// ---------------------------------------------------------------- 自由探索
function renderFree() {
  const s = currentFreeState();
  const P = app.verifier ? app.verifier.P : null;
  $("#hud-stage").textContent = "自由探索";
  const last = app.free.moves[app.free.moves.length - 1];
  $("#hud-move").textContent = last || "·";
  $("#hud-move-desc").textContent = last ? MOVE_DESC(last) : "点按钮、按键盘字母，或在贴纸上拖动";
  $("#hud-done").hidden = true;
  $("#progress-text").textContent = `${app.free.moves.length} 步`;
  $("#timeline").innerHTML = "";
  $("#timeline").dataset.built = "";
  $("#stage-list").innerHTML = "";
  $("#verify-box").innerHTML = "";
  const n = app.free.moves.length;
  const simp = simplifyNames(app.free.moves);
  $("#free-moves").innerHTML = n ? `已拧 ${n} 步${simp.length !== n ? `（相邻同一面合并后 ${simp.length} 步）` : ""}：<code>${esc(simp.join(" ") || "互相抵消")}</code>` : "当前：已还原";
  if (!P || !s) return;
  const rows = {
    lbl: [["底层十字", P.cross], ["底层四角", P.firstLayer], ["中层四棱", P.f2l], ["顶层十字", P.llEdgesOriented], ["顶面同色", P.oll], ["顶层角", P.llCorners], ["还原", P.solved]],
    cfop: [["Cross", P.cross], ["F2L", P.f2l], ["OLL", P.oll], ["PLL", P.solved]],
    roux: [["左块", P.fb], ["右块", P.sb], ["CMLL", P.cmll], ["LSE", P.rouxSolved]],
  };
  $("#free-progress").innerHTML = METHOD_KEYS.map((k) => {
    let chain = true;
    const items = rows[k].map(([label, f]) => { chain = chain && f(s); return `<span class="${chain ? "ok" : ""}">${chain ? "✓" : "○"} ${label}</span>`; }).join("");
    return `<div class="fp-row"><b>${METHODS[k].name}</b><div>${items}</div></div>`;
  }).join("") + `<p class="fine">按各方法的阶段顺序累计：前一阶段没完成，后面的阶段不算完成。</p>`;
}
function currentFreeState() {
  if (!app.core) return null;
  return CubeState.solved().applyAll(app.core, app.core.parse(app.free.moves));
}
const FACE_BTNS = ["U", "D", "L", "R", "F", "B"];
$("#free-pad").innerHTML = FACE_BTNS.map((f) => `<div class="pad-col"><button type="button" data-turn="${f}">${f}</button><button type="button" data-turn="${f}'">${f}'</button><button type="button" data-turn="${f}2">${f}2</button></div>`).join("");
async function freeTurn(name) {
  if (app.mode !== "free") return;
  app.free.moves.push(name);
  renderFree();
  await view.animate(name, Math.min(dur(), 240));
}

// ---------------------------------------------------------------- 打乱输入
function parseScramble(text) {
  // 全角标点转半角；逗号、冒号、括号在 cubing.js 记号里有意义（交换子 [A, B]、共轭 [A: B]、重复 (A)n），保留
  const t = text.replace(/[’‘`´′]/g, "'").replace(/，/g, ",").replace(/：/g, ":").replace(/（/g, "(").replace(/）/g, ")").replace(/【/g, "[").replace(/】/g, "]").replace(/[；;\n\r\t]/g, " ").trim();
  if (!t) return { moves: [] };
  let alg;
  try { alg = Alg.fromString(t); } catch (e) { return { error: "无法解析这段公式，请检查记号。" }; }
  const out = [];
  for (const mv of alg.expand().experimentalLeafMoves()) {
    const fam = mv.family;
    if (!FACE_BTNS.includes(fam) || mv.innerLayer != null || mv.outerLayer != null) return { error: `只接受 U D L R F B 六个面的转动，不支持“${mv.toString()}”（中层、双层或整体转动会改变中心朝向）。` };
    const a = ((mv.amount % 4) + 4) % 4;
    if (a === 1) out.push(fam); else if (a === 2) out.push(fam + "2"); else if (a === 3) out.push(fam + "'");
  }
  if (out.length > 400) return { error: "打乱太长（超过 400 步）。" };
  return { moves: out };
}
let randomScrambleFn = null;
async function randomScramble() {
  try {
    if (!randomScrambleFn) randomScrambleFn = (await import("cubing/scramble")).randomScrambleForEvent;
    const alg = await Promise.race([randomScrambleFn("333"), new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 12000))]);
    return { text: alg.toString(), kind: "随机状态打乱（cubing.js）", randomState: true };
  } catch (e) {
    // 退路：随机 25 步（不是随机状态）
    const faces = FACE_BTNS, suf = ["", "2", "'"];
    const out = []; let last = "", prevAxis = -1;
    while (out.length < 25) {
      const f = faces[Math.floor(Math.random() * 6)];
      const ax = "UDLRFB".indexOf(f) >> 1;
      if (f === last || (ax === prevAxis && out.length && ("UDLRFB".indexOf(out[out.length - 1][0]) >> 1) === ax && out.length > 1 && ("UDLRFB".indexOf(out[out.length - 2][0]) >> 1) === ax)) continue;
      out.push(f + suf[Math.floor(Math.random() * 3)]); last = f; prevAxis = ax;
    }
    return { text: out.join(" "), kind: "随机 25 步打乱（随机状态生成器不可用时的退路）" };
  }
}

// ---------------------------------------------------------------- Worker 求解
let worker = null, workerReady = null, reqId = 0;
const pending = new Map();
function getWorker() {
  if (worker) return workerReady;
  try {
    worker = new Worker(new URL("./worker/solver.worker.js", import.meta.url), { type: "module" });
    workerReady = new Promise((resolve, reject) => {
      const to = setTimeout(() => reject(new Error("worker timeout")), 20000);
      worker.addEventListener("message", (e) => {
        if (e.data && e.data.hello) { clearTimeout(to); resolve(worker); return; }
        const p = pending.get(e.data.id);
        if (p) { pending.delete(e.data.id); e.data.ok ? p.resolve(e.data) : p.reject(new Error(e.data.error)); }
      });
      worker.addEventListener("error", (e) => { clearTimeout(to); reject(e); });
    });
  } catch (e) { workerReady = Promise.reject(e); }
  return workerReady;
}
async function solveRemote(method, scramble) {
  try {
    const w = await getWorker();
    const id = ++reqId;
    return await new Promise((resolve, reject) => { pending.set(id, { resolve, reject }); w.postMessage({ id, method, scramble }); });
  } catch (e) {
    // 退路：主线程计算（同一套代码）
    const { MethodSolver } = await import("./solver/methods.js");
    if (!app.mainSolver) app.mainSolver = new MethodSolver(app.core);
    const t0 = performance.now();
    const res = app.mainSolver.solve(method, scramble);
    const ms = performance.now() - t0;
    return { res, ms, check: app.verifier.verify(method, scramble, null, res), mainThread: true, fallbackReason: String(e && e.message || e) };
  }
}
async function solveSource(method) {
  const src = app.source;
  if (app.results[method]) return;
  app.pendingMsg = "正在计算…";
  render();
  const out = await solveRemote(method, src.scramble);
  if (app.source !== src) return; // 已切换
  app.results[method] = { res: out.res, check: out.check, ms: out.ms, where: out.mainThread ? "main" : "worker" };
  app.pendingMsg = null;
}

// ---------------------------------------------------------------- 模式切换
async function setMode(mode) {
  pause();
  app.mode = mode;
  document.body.dataset.mode = mode;
  $$(".modes [data-mode]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.mode === mode)));
  $$(".mode-pane").forEach((p) => (p.hidden = p.dataset.pane !== mode));
  view.dragEnabled = mode === "free";
  lastStageForCam = null;
  app.userMovedCamera = false;
  trStopTimer();
  document.body.classList.remove("is-typing");
  libSyncScrollPad();
  if (mode === "library") { await enterLibrary(); return; }
  if (mode === "trainer") { await enterTrainer(); return; }
  if (mode === "example") { await loadExample(app.exampleIndex); return; }
  if (mode === "free") { document.body.dataset.method = app.method; view.setMoves(app.free.moves); view.look("home"); render(); return; }
  if (mode === "solve") {
    if (app.source && app.source.kind !== "example") { loadResult(app.method); seek(0, { user: false }); }
    else { app.source = null; app.results = {}; loadResult(app.method); view.setMoves([]); render(); }
  }
}
async function loadExample(i) {
  app.exampleIndex = i;
  const ex = EXAMPLES[i];
  app.source = { kind: "example", id: ex.id, scramble: ex.scramble.split(" ") };
  app.results = {};
  for (const k of METHOD_KEYS) {
    const res = ex.solutions[k];
    const check = app.verifier ? app.verifier.verify(k, ex.scramble, null, res) : null;
    app.results[k] = { res, check, ms: null };
  }
  $$("#example-picker [data-example]").forEach((b) => b.setAttribute("aria-selected", String(Number(b.dataset.example) === i)));
  loadResult(app.method);
  lastStageForCam = null;
  app.userMovedCamera = false;
  app.touched = false;
  seek(0, { user: false });
}
async function setMethod(k) {
  pause();
  app.method = k;
  document.body.dataset.method = k;
  lastStageForCam = null;
  app.userMovedCamera = false;
  if (app.mode === "free") { render(); return; }
  if (app.source && !app.results[k] && app.source.kind !== "example") await solveSource(k);
  loadResult(k);
  seek(0, { user: false });
}
async function startSolve(scrambleMoves, kind, label) {
  app.source = { kind, id: `s${Date.now()}`, scramble: scrambleMoves, label };
  app.results = {};
  loadResult(app.method);
  view.setMoves(scrambleMoves);
  try {
    await solveSource(app.method);
    loadResult(app.method);
    app.touched = true; // 通用求解：直接进入阶段讲解视图
    seek(0, { user: false });
    $("#solve-msg").textContent = label ? `${label}：已用${METHODS[app.method].name}求解。切换方法会用同一个打乱重新计算。` : "";
  } catch (e) {
    app.pendingMsg = null;
    $("#solve-msg").textContent = "求解失败：" + e.message;
    render();
  }
}

// ---------------------------------------------------------------- 公式库
// 数据在构建期生成并独立验算（tools/gen-library.mjs、tools/verify-library.mjs）；这里按需加载，
// 每打开一个情况，再用 cubing.js 从这个情况出发复算一次。
let LIB = null;
const libDiagCache = new Map();
const LIB_CAM = { F2L: "home", OLL: "top", PLL: "top", CMLL: "top", LSE: "front" };
const LIB_GOAL = {
  F2L: { pre: (P, s) => P.cross(s) && slotsOk(s, ["FL", "BR", "BL"]) && !slotsOk(s, ["FR"]), done: (P, s) => P.f2l(s) },
  OLL: { pre: (P, s) => P.f2l(s) && !P.oll(s), done: (P, s) => P.oll(s) },
  PLL: { pre: (P, s) => P.oll(s) && !P.solved(s), done: (P, s) => P.solved(s) },
  CMLL: { pre: (P, s) => P.sb(s) && !P.cmll(s), done: (P, s) => P.cmll(s) },
};
const LSE_GOAL = { "4a": "lseEOFree", "4b": "lseULUR", "4c": "rouxSolved" };
const libCases = (set = app.lib.set) => (LIB ? LIB[set] : []);
const libGroupOf = (set, c) => (set === "LBL" ? c.step : set === "LSE" ? null : c.group);
const libGroupName = (set, g) => (set === "LBL" ? g : LIB_GROUP_ZH[g] || g);
const libLabel = (set, c) => (set === "F2L" || set === "OLL" ? c.id.replace(/^(F2L|OLL) /, "") : set === "LBL" ? c.title.replace(/^.*：/, "") : set === "LSE" ? c.title : c.id);
const moveCount = (names) => names.filter((n) => !"xyz".includes(n[0])).length;
function libDiagram(set, c) {
  const key = `${set}:${c.id}`;
  if (libDiagCache.has(key)) return libDiagCache.get(key);
  const setup = c.setup;
  let svg;
  if (set === "F2L") svg = isoDiagram(setup, { show: SHOW.f2l, label: `${c.id} 小图` });
  else if (set === "OLL") svg = llDiagram(setup, "oll");
  else if (set === "PLL") svg = llDiagram(setup, "pll");
  else if (set === "CMLL") svg = llDiagram(setup, "cmll");
  else if (set === "LSE") svg = isoDiagram(setup, { label: `${c.title} 小图` });
  else if (c.show === "all") svg = llDiagram(setup, c.id === "yellow-cross" || c.id === "sune" ? "oll" : "pll");
  else svg = isoDiagram(setup, { show: SHOW[c.show === "f2l" ? "f2l" : "firstLayer"], label: `${c.title} 小图` });
  libDiagCache.set(key, svg);
  return svg;
}
// 一个情况 → 播放器程序
function libProgram(set, c) {
  const base = { kind: "library", id: `lib:${set}:${c.id}`, setup: c.setup, chip: METHODS[app.lib.method].name, focus: null };
  const hudStage = (title) => (si, finished) => (finished ? `✓ ${esc(title)}<span class="long"> · 完成</span>` : `${esc(title)}${si >= 0 && base.stages.length > 1 && !base.stages[si].aside ? `<span class="long"> · ${esc(base.stages[si].title)}</span>` : ""}`);
  if (set === "LSE") {
    Object.assign(base, {
      title: c.title, cam: LIB_CAM.LSE, show: null, doneText: "六条棱与中心归位，还原",
      stages: c.stages.map((st) => ({ id: st.id, title: `${st.id} ${st.title}`, short: st.id, steps: [{ moves: st.moves, label: st.title }], focus: new Set(st.focus.e.map((i) => "E" + i)), goal: LSE_GOAL[st.id] })),
    });
  } else if (set === "LBL") {
    const reps = c.reps || 1;
    const one = c.moves.length / reps;
    Object.assign(base, {
      title: c.step, cam: c.cam, show: c.show === "all" ? null : SHOW[c.show], doneText: "这一步完成",
      focus: new Set([...c.focus.e.map((i) => "E" + i), ...c.focus.c.map((i) => "C" + i)]),
      stages: Array.from({ length: reps }, (_, k) => ({ id: `rep${k}`, title: reps > 1 ? `第 ${k + 1} 次` : "公式", short: reps > 1 ? `第 ${k + 1} 次` : "公式", steps: [{ moves: c.moves.slice(k * one, (k + 1) * one) }] })),
    });
  } else {
    const back = c.netRot ? invertNames(c.netRot.split(" ")) : [];
    Object.assign(base, {
      title: c.id, cam: LIB_CAM[set], show: set === "F2L" ? SHOW.f2l : set === "CMLL" ? SHOW.cmll : null,
      focus: set === "F2L" ? new Set(["C4", "E8"]) : null,
      doneText: { F2L: "前两层完成", OLL: "顶面全黄", PLL: "整体还原", CMLL: "顶层四角对好" }[set],
      stages: [{ id: "alg", title: "公式", short: set === "PLL" || set === "CMLL" ? c.id : "公式", steps: [{ moves: c.names }] },
        ...(back.length ? [{ id: "back", title: "整体转回（只换观察方向）", short: "转回", aside: true, steps: [{ moves: back }] }] : [])],
    });
  }
  base.hudStage = hudStage(base.title);
  base.check = libCheck(set, c, base);
  return base;
}
// 本页复核：cubing.js KPuzzle 从这个情况出发逐段执行，检查前提、每一小步的目标和最终目标
function libCheck(set, c, prog) {
  if (!app.kp || !app.verifier) return null;
  const { P, view: V } = app.verifier;
  try {
    let pat = app.kp.defaultPattern().applyAlg(prog.setup.join(" "));
    const s0 = V(pat);
    let pre = true, steps = true;
    if (LIB_GOAL[set]) pre = LIB_GOAL[set].pre(P, s0);
    else if (set === "LBL") pre = P[c.keep](s0) && !P.solved(s0);
    else if (set === "LSE") pre = P.sb(s0) && !P.rouxSolved(s0);
    for (const st of prog.stages) {
      const mv = st.steps.flatMap((x) => x.moves);
      if (mv.length) pat = pat.applyAlg(mv.join(" "));
      if (st.goal && !P[st.goal](V(pat))) steps = false;
    }
    const s1 = V(pat);
    const done = LIB_GOAL[set] ? LIB_GOAL[set].done(P, s1) : set === "LSE" ? P.rouxSolved(s1) : P.solved(s1);
    return { ok: pre && steps && done, pre, steps, done };
  } catch (e) { console.error(e); return { ok: false, error: String(e.message || e) }; }
}
async function enterLibrary() {
  document.body.dataset.method = app.lib.method;
  if (!LIB || !app.kp) {
    app.prog = null;
    $("#lib-grid").innerHTML = '<p class="stage-empty">正在加载公式库…</p>';
    render();
    await coreReady;
    if (!LIB) LIB = (await import("./data/library.json")).default;
    if (app.mode !== "library") return;
  }
  renderLibPane();
  libOpen(app.lib.id && libCases().some((c) => c.id === app.lib.id) ? app.lib.id : libCases()[0].id);
}
function libSetMethod(k) {
  app.lib.method = k;
  document.body.dataset.method = k;
  libSetSet(LIB_SETS[k][0].key);
}
function libSetSet(set) {
  app.lib.set = set;
  app.lib.group = "all";
  renderLibPane();
  libOpen(libCases()[0].id);
}
function libOpen(id) {
  const set = app.lib.set;
  const c = libCases(set).find((x) => x.id === id);
  if (!c) return;
  app.lib.id = id;
  $$("#lib-grid [data-lib-case]").forEach((b) => { const on = b.dataset.libCase === id; b.classList.toggle("is-sel", on); b.setAttribute("aria-pressed", String(on)); });
  loadProgram(libProgram(set, c));
  renderLibCard(set, c);
  libSyncChips();
  libSyncScrollPad();
}
function renderLibPane() {
  const { method, set, group } = app.lib;
  $("#lib-methods").innerHTML = Object.keys(LIB_SETS).map((k) => `
    <button type="button" role="tab" data-lib-method="${k}" data-m="${k}" aria-selected="${k === method}">
      <b>${METHODS[k].name}</b><span>${LIB_SETS[k].map((s) => s.name).join(" · ")}</span>
    </button>`).join("");
  const sets = LIB_SETS[method];
  $("#lib-sets").hidden = sets.length < 2;
  $("#lib-sets").innerHTML = sets.map((s) => `<button type="button" role="tab" data-lib-set="${s.key}" aria-selected="${s.key === set}">${esc(s.name)}<small>${s.key === "LSE" ? "要点 + 例子" : `${libCases(s.key).length} 种`}</small></button>`).join("");
  $("#lib-set-note").textContent = LIB_TEXT[set].note;
  const cases = libCases(set);
  const groups = [];
  for (const c of cases) { const g = libGroupOf(set, c); if (g && !groups.includes(g)) groups.push(g); }
  $("#lib-groups").hidden = groups.length < 2;
  $("#lib-groups").innerHTML = [["all", "全部", cases.length], ...groups.map((g) => [g, libGroupName(set, g), cases.filter((c) => libGroupOf(set, c) === g).length])]
    .map(([g, name, n]) => `<button type="button" data-lib-group="${esc(g)}" aria-pressed="${g === group}" title="${g === "all" || set === "LBL" ? "" : esc(g)}">${esc(name)}<small>${n}</small></button>`).join("");
  const shown = cases.filter((c) => group === "all" || libGroupOf(set, c) === group);
  $("#lib-grid").className = `lib-grid lib-grid-${set.toLowerCase()}`;
  $("#lib-grid").innerHTML = (set === "LSE" ? `<ol class="lse-points">${LIB_TEXT.LSE.points.map((t) => `<li>${esc(t)}</li>`).join("")}<li>${esc(lseSpaceText())}</li></ol>` : "") +
    shown.map((c) => `<button type="button" class="lib-tile${c.id === app.lib.id ? " is-sel" : ""}" data-lib-case="${esc(c.id)}" aria-pressed="${c.id === app.lib.id}" title="${esc(c.id)}${libGroupOf(set, c) ? ` · ${esc(libGroupName(set, libGroupOf(set, c)))}` : ""}">
      <span class="lib-dia" aria-hidden="true">${libDiagram(set, c)}</span><b>${esc(libLabel(set, c))}</b></button>`).join("");
  const S = STATS.library;
  $("#lib-fine").innerHTML = `${esc(LIB_FINE)}${S ? ` 构建时共在 ${S.statesChecked.toLocaleString("en-US")} 个完整状态上验算，失败 ${S.failures} 次：` : " 验算记录："}<a href="./verification-library.json">公式库验算记录</a>。`;
}
function lseSpaceText() {
  const L = LIB.lseStateSpace, d = L.badEdgeDistribution, f = (n) => Number(n).toLocaleString("en-US");
  return `坏棱总是偶数条。本站穷举了只用 M、U 能到达的全部 ${f(L.reachable)} 个状态，其中中心与顶层四角都已对齐的 ${f(L.alignedCentersAndCorners)} 个里，坏棱 0、2、4、6 条的分别有 ${f(d[0])}、${f(d[2])}、${f(d[4])}、${f(d[6])} 个。`;
}
function renderLibCard(set, c) {
  const p = app.prog;
  const grp = libGroupOf(set, c);
  const chk = p.check;
  const L = STATS.library;
  // 上半张（桌面上吸顶）：编号、小图、公式与逐步按钮；下半张：目标与验算说明
  const badge = !chk ? "" : `<span class="lc-badge ${chk.ok ? "is-ok" : "is-bad"}">${chk.ok ? "✓ 已验算" : "✗ 未通过"}</span>`;
  let head, body, goal;
  if (set === "LSE") {
    head = `<b class="lc-id">LSE 例子 · ${esc(c.title)}${badge}</b><span class="lc-sub">共 ${c.len} 步（${esc(c.profile)}）</span>`;
    body = `<ol class="lc-stages">${p.stages.map((st, si) => `<li><p><b>${esc(st.title)}</b><span>${st.steps[0].moves.length} 步</span></p><div class="chips" data-lib-chips="${si}"></div></li>`).join("")}</ol>`;
    goal = "两侧块保持；只用 M、U，六条棱和中间一列的中心归位，魔方还原";
  } else if (set === "LBL") {
    head = `<b class="lc-id">${esc(c.step)}${badge}</b><span class="lc-sub">${esc(c.title)}</span>`;
    body = `<p class="lc-alg"><code>${esc(c.alg)}</code>${c.reps > 1 ? `<span>× ${c.reps} · 共 ${c.moves.length} 步</span>` : `<span>${moveCount(c.moves)} 步</span>`}</p><div class="chips" data-lib-chips="all"></div>`;
    goal = c.goal;
  } else {
    head = `<b class="lc-id">${esc(set === "PLL" ? `${c.id} 型` : c.id)}${badge}</b><span class="lc-sub">${esc(libGroupName(set, grp))}<small>${esc(grp)}</small></span><span class="lc-desc">${esc(c.desc)}</span>`;
    body = `<p class="lc-alg"><code>${esc(c.alg)}</code><span>${moveCount(c.names)} 步</span></p><div class="chips" data-lib-chips="all"></div>`;
    goal = LIB_TEXT[set].goal;
  }
  // 构建时的多状态验算（数字取自 reports/verify-library.json，经 tools/make-stats.mjs 写入 stats.json）
  let build = "";
  if (L && LIB_TEXT[set].build) build = LIB_TEXT[set].build(L.perCase[set] - 1);
  else if (L && set === "LBL") build = L.lbl[c.id] > 1 ? `构建时另在 ${L.lbl[c.id] - 1} 个其余块随机的完整状态上执行，全部达成` : "这个情况本身就是完整状态，构建时已复算";
  else if (L && set === "LSE") build = "构建时已逐小步复算";
  const proof = !chk ? "cubing.js 复核模块没有加载成功，暂未验算" : chk.ok ? `本页用 cubing.js 从这个情况出发重算：${set === "LSE" ? "三个小步的目标依次达成，最后还原" : "执行后目标达成"}。${build ? build + "。" : ""}` : "cubing.js 重算没有通过，请勿使用这条公式。";
  const rot = c.netRot ? `<p class="fine">这条写法含整体转动，结束时魔方整体转了 <code>${esc(c.netRot)}</code>（只换观察方向）；播放条最后一段把它转回来，不计入公式步数。</p>` : c.names && c.names.some((n) => "xyz".includes(n[0])) ? `<p class="fine">这条写法含整体转动（只换观察方向），不计入步数。</p>` : "";
  const src = c.url ? `<p class="fine">编号与分组按状态匹配 SpeedCubeDB · <a href="${esc(c.url)}" target="_blank" rel="noopener noreferrer">来源页 ↗</a></p>` : "";
  $("#lib-card").dataset.prog = p.id;
  $("#lib-card").innerHTML = `<div class="lc-head"><span class="lc-dia" aria-hidden="true">${libDiagram(set, c)}</span><div class="lc-title">${head}</div></div>${body}`;
  $("#lib-detail").innerHTML = `<p class="lc-goal"><em>目标</em>${esc(goal)}</p>
    <div class="verify-row ${!chk ? "" : chk.ok ? "is-ok" : "is-bad"}"><b>${!chk ? "尚未复核" : chk.ok ? "✓ 已验算" : "✗ 复核未通过"}</b><span>${esc(proof)}</span></div>${rot}${src}`;
}
// 桌面上说明卡吸顶：面板滚动留白跟着卡片高度走，键盘切换焦点、滚动定位时情况小图不会被卡片挡住
const deskQuery = window.matchMedia("(min-width: 861px)");
function libSyncScrollPad() {
  const panel = $("#panel"), card = $("#lib-card");
  panel.style.scrollPaddingTop = app.mode === "library" && deskQuery.matches && card.offsetHeight ? `${card.offsetHeight + 20}px` : "";
}
if (window.ResizeObserver) new ResizeObserver(libSyncScrollPad).observe($("#lib-card"));
deskQuery.addEventListener("change", libSyncScrollPad);
// 面板里的公式按钮：随播放进度标出已做 / 下一步，点任意一步跳到它之后
function libSyncChips() {
  if (!app.prog || app.prog.kind !== "library" || $("#lib-card").dataset.prog !== app.prog.id) return; // 说明卡还是上一个情况的
  $$("#lib-card [data-lib-chips]").forEach((box) => {
    const which = box.dataset.libChips;
    const bounds = which === "all" ? app.stageBounds.filter((b) => !app.prog.stages[b.si].aside) : [app.stageBounds[Number(which)]];
    box.innerHTML = bounds.map((b) => app.flat.slice(b.start, b.end).map((x, k) => {
      const gi = b.start + k;
      return `<button type="button" class="mv ${gi < app.pos ? "done" : gi === app.pos ? "next" : ""}" data-seek="${gi + 1}" title="跳到这一步之后">${esc(x.name)}</button>`;
    }).join("")).join('<i class="mv-sep"></i>');
  });
}

async function libGoto(id) {
  Object.assign(app.lib, { method: "cfop", set: "F2L", group: "all", id });
  await setMode("library");
}

// ---------------------------------------------------------------- 十字训练
// 题库在构建期生成（tools/gen-trainer.mjs）；本页只做查表和按状态判定。十字最少步用精确距离表（trainer/cross.js），
// 扩展十字的“最少步”是构建期在 k 步内穷尽搜索的结果。页面上列出的每条路线，打开题目时都在 cubing.js 中再复算一次。
let BANK = null;
const TR_SLOT_NAME = { FR: "右前", FL: "左前", BR: "右后", BL: "左后" };
const trPairName = (slot) => `白${SLOT_INFO[slot].colors}角 + ${SLOT_INFO[slot].colors}棱`;
const trRand = (n) => Math.floor(Math.random() * n);
const trPairShow = (slot) => new Set([`C${SLOT_INFO[slot].c}`, `E${SLOT_INFO[slot].e}`, ...KEYS.centers]);
const TR_PAD = ["U", "D", "L", "R", "F", "B"].map((f) => `<div class="pad-col">${[f, f + "'", f + "2"].map((n) => `<button type="button" data-tr="key" data-key="${n}">${n}</button>`).join("")}</div>`).join("");
const trChips = (names) => names.length ? names.map((n) => `<span class="mv mv-static">${esc(n)}</span>`).join("") : '<span class="fine">（不用转）</span>';
const trVerifyLine = () => {
  const S = STATS.trainer;
  const f = (n) => Number(n).toLocaleString("en-US");
  return S ? `<p class="fine">构建时另写 BFS 与双向搜索独立验算：${f(S.crossPuzzles)} 道十字题、${f(S.xcrossPuzzles)} 道扩展十字题的全部 ${f(S.xcrossSubsets)} 个“题目 × 组合”、${f(S.randomStates)} 个随机状态上的在线最少步计算，失败 ${S.failures} 次。<a href="./verification-trainer.json">十字训练验算记录</a></p>` : "";
};
// cubing.js 独立复算：打乱 + 方案之后，十字是否完成、哪几组完成
function kpEval(scramble, moves) {
  if (!app.kp || !app.verifier) return null;
  const { P, view: V } = app.verifier;
  let pat = app.kp.defaultPattern().applyAlg(scramble.join(" "));
  if (moves.length) pat = pat.applyAlg(moves.join(" "));
  const s = V(pat);
  return { cross: P.cross(s), slots: SLOT_KEYS.filter((k) => slotsOk(s, [k])) };
}
function kpCheck(scramble, moves, slots = []) {
  const e = kpEval(scramble, moves);
  return e && e.cross && slots.every((k) => e.slots.includes(k));
}
async function enterTrainer() {
  document.body.dataset.method = "cfop";
  if (!app.tr) {
    app.prog = null;
    render();
    await coreReady;
    const [bank, lib] = await Promise.all([import("./data/trainer.json"), LIB ? { default: LIB } : import("./data/library.json")]);
    BANK = bank.default; LIB = lib.default;
    await new Promise((r) => setTimeout(r, 30)); // 先让“正在准备题库”画出来，再建十字距离表
    if (!app.tr) {
      app.tr = {
        T: makeCrossTrainer(app.core), tab: "cross",
        cross: { level: "l24", timer: false, onlyCross: false, cur: null, n: 0, stats: { n: 0, done: 0, extra: 0 }, used: { l1: new Set(), l24: new Set() } },
        pair: { slot: "FR", cur: null, loading: false, n: 0, stats: { n: 0, ok: 0 } },
        xc: { type: "X", cur: null, n: 0, stats: { n: 0, ok: 0 }, used: new Set() },
      };
    }
    if (app.mode !== "trainer") return;
  }
  trShowTab(app.tr.tab);
}
function trShowTab(tab) {
  const tr = app.tr;
  tr.tab = tab;
  trStopTimer();
  showPlayer();
  $$("#tr-tabs [data-tr-tab]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.trTab === tab)));
  const cur = tr[tab === "cross" ? "cross" : tab === "pair" ? "pair" : "xc"].cur;
  if (!cur) { if (tab === "cross") trNewCross(); else if (tab === "pair") trNewPair(); else trNewX(); return; }
  if (tab === "cross") { cur.covered = false; trViewCross(); } else if (tab === "pair") trViewPair(); else trViewX();
  renderTrainer();
}
function trBase(extra) {
  return { kind: "trainer", chip: "十字训练", setup: [], stages: [], show: null, focus: null, cam: "bottom", hudStage: null, idleText: "白色在底 · 拖动魔方从各个角度观察", emptyText: "观察中 · 检查或揭晓后可以在这里播放", ...extra };
}
function trPlay(prog) { showPlayer(); loadProgram(prog); play(); }

// ---------- 规划十字 ----------
async function trNewCross() {
  const c = app.tr.cross;
  trStopTimer();
  let scramble, label;
  if (c.level === "rand") {
    c.loading = true;
    renderTrainer();
    const r = await randomScramble();
    c.loading = false;
    scramble = r.text.split(" ");
    label = r.randomState ? "随机状态打乱（cubing.js）" : r.kind;
  } else {
    const list = BANK.cross[c.level], used = c.used[c.level];
    if (used.size >= list.length) used.clear();
    let i;
    do { i = trRand(list.length); } while (used.has(i));
    used.add(i);
    scramble = list[i].s.split(" ");
    label = `${TRAINER_TEXT.levels[c.level]} · 题库第 ${i + 1} 题`;
  }
  const st = app.tr.T.stateOf(scramble);
  c.cur = { n: ++c.n, scramble, st, d: app.tr.T.dist(st), label, input: "", msg: "", res: null, first: null, opt: null, covered: false, timeLeft: null };
  if (app.mode !== "trainer" || app.tr.tab !== "cross") return;
  showPlayer();
  trViewCross();
  if (c.timer) trStartTimer();
  renderTrainer();
}
function trCrossProg(stages = [], title = "观察") {
  const c = app.tr.cross, cur = c.cur;
  return trBase({
    id: `cross:${cur.n}:${title}`, title: "规划十字", setup: cur.scramble, stages, show: c.onlyCross ? SHOW.cross : null, cover: cur.covered,
    hudStage: () => `规划十字<span class="long"> · ${esc(TRAINER_TEXT.levels[c.level])}</span>`,
  });
}
function trViewCross() { loadProgram(trCrossProg()); }
function trCrossProgram(moves, title, sub) {
  const prog = trCrossProg([{ id: "p", title, short: title, steps: [{ moves }] }], title);
  prog.doneText = `${title}执行完毕`;
  prog.doneSub = sub;
  return prog;
}
function trCheckCross() {
  const c = app.tr.cross, cur = c.cur;
  cur.input = $("#tr-input") ? $("#tr-input").value : cur.input;
  const p = parseScramble(cur.input);
  if (p.error) { cur.msg = p.error; renderTrainer(); return; }
  if (!p.moves.length) { cur.msg = "先写下你的完整十字方案（可以用下面的按钮输入）。"; renderTrainer(); return; }
  const g = app.tr.T.grade(cur.st, p.moves);
  g.names = p.moves;
  g.kp = kpCheck(cur.scramble, p.moves);
  cur.res = g; cur.msg = "";
  if (!cur.first) { cur.first = g; c.stats.n++; if (g.done) { c.stats.done++; c.stats.extra += g.extra; } }
  trUncover();
  renderTrainer();
}
function trRevealCross() {
  const cur = app.tr.cross.cur;
  if (!cur.opt) {
    const o = app.tr.T.optimal(cur.st);
    o.sols = [o.primary, ...o.alternatives].map((s) => ({ moves: s, ok: kpCheck(cur.scramble, s) && s.length === o.length }));
    cur.opt = o;
  }
  trUncover();
  renderTrainer();
}
// 15 秒观察：时间到就把魔方遮成灰色（只遮颜色，不动状态），检查或揭晓后恢复
let trTimer = null;
function trStartTimer() {
  const cur = app.tr.cross.cur;
  cur.timeLeft = 15;
  trStopTimer();
  trTimer = setInterval(() => {
    if (app.mode !== "trainer" || app.tr.tab !== "cross" || app.tr.cross.cur !== cur) { trStopTimer(); return; }
    cur.timeLeft--;
    if (cur.timeLeft <= 0) {
      trStopTimer();
      cur.timeLeft = 0;
      cur.covered = true;
      if (app.prog) { app.prog.cover = true; renderProgram(); }
      renderTrainer();
      return;
    }
    const el = $("#tr-timer");
    if (el) el.innerHTML = trTimerText(cur);
  }, 1000);
}
function trStopTimer() { if (trTimer) { clearInterval(trTimer); trTimer = null; } }
const trTimerText = (cur) => cur.covered ? "观察时间到，魔方已遮住。凭记忆写下方案，或点“显示魔方”。" : `观察剩余 <b>${cur.timeLeft}</b> 秒`;
function trUncover() {
  const cur = app.tr.cross.cur;
  trStopTimer();
  if (!cur.covered) return;
  cur.covered = false;
  if (app.prog) { app.prog.cover = false; renderProgram(); }
}

// ---------- 跟踪一组 ----------
async function trNewPair() {
  const pr = app.tr.pair;
  pr.loading = true; pr.msg = "";
  renderTrainer();
  let made = null;
  for (let tries = 0; tries < 6 && !made; tries++) {
    const r = await randomScramble();
    const scramble = r.text.split(" ");
    const st = app.tr.T.stateOf(scramble);
    const opt = app.tr.T.optimal(st);
    const qs = {};
    for (const k of SLOT_KEYS) qs[k] = buildPairQuestion(app.core, scramble, opt.primary, k);
    const slot = qs[pr.slot] ? pr.slot : SLOT_KEYS.find((k) => qs[k]);
    if (!slot) continue;
    made = { n: ++pr.n, scramble, st, cross: opt.primary, d: opt.length, crossOk: kpCheck(scramble, opt.primary), label: r.randomState ? "随机状态打乱（cubing.js）" : r.kind, qs, slot, answer: null, follow: undefined };
  }
  pr.loading = false;
  if (!made) { pr.msg = "这几次打乱都没有合适的题，请再点一次“新题”。"; renderTrainer(); return; }
  pr.cur = made;
  if (app.mode !== "trainer" || app.tr.tab !== "pair") return;
  showPlayer();
  trViewPair();
  renderTrainer();
}
function trPairProgram(stages = [], title = "观察", setup = null) {
  const cur = app.tr.pair.cur;
  return trBase({
    id: `pair:${cur.n}:${cur.slot}:${title}`, title: "跟踪一组", setup: setup || cur.scramble, stages, cam: "home",
    show: new Set([...KEYS.cross, ...trPairShow(cur.slot)]), focus: new Set([`C${SLOT_INFO[cur.slot].c}`, `E${SLOT_INFO[cur.slot].e}`]),
    hudStage: () => `跟踪一组<span class="long"> · ${esc(TR_SLOT_NAME[cur.slot])}</span>`,
    idleText: `高亮的是白色十字的四条棱和${TR_SLOT_NAME[cur.slot]}这一组`,
  });
}
function trViewPair() { loadProgram(trPairProgram()); }
function trPickPair(i) {
  const pr = app.tr.pair, cur = pr.cur;
  if (cur.answer != null) return;
  cur.answer = i;
  const q = cur.qs[cur.slot];
  pr.stats.n++;
  if (q.options[i].correct) pr.stats.ok++;
  const hit = f2lCaseForSlot(app.core, q.after, cur.slot, LIB.F2L);
  cur.caseId = hit.id || null;
  cur.desc = describePair(q.after, cur.slot);
  cur.follow = pairFollowUp(app.core, cur.scramble, cur.cross, cur.slot, LIB.F2L);
  if (cur.follow) cur.follow.ok = kpCheck(cur.scramble, [...cur.cross, ...cur.follow.toFR, ...cur.follow.auf, ...cur.follow.names, ...cur.follow.back], [cur.slot]);
  renderTrainer();
}
function trPlayPairFollow() {
  const cur = app.tr.pair.cur, f = cur.follow;
  const stages = [
    ...(f.toFR.length ? [{ id: "rot", title: `转到右前（整体 ${f.toFR.join(" ")}）`, short: "转到右前", aside: true, steps: [{ moves: f.toFR }] }] : []),
    ...(f.auf.length ? [{ id: "auf", title: "调整顶层", short: "调顶层", steps: [{ moves: f.auf }] }] : []),
    { id: "alg", title: `${f.id} 公式`, short: f.id, steps: [{ moves: f.names }] },
    ...(f.back.length ? [{ id: "back", title: "整体转回（只换观察方向）", short: "转回", aside: true, steps: [{ moves: f.back }] }] : []),
  ];
  const prog = trPairProgram(stages, "follow", [...cur.scramble, ...cur.cross]);
  prog.doneText = `十字 + ${TR_SLOT_NAME[cur.slot]}这一组完成`;
  prog.check = { ok: !!f.ok };
  trPlay(prog);
}

// ---------- 扩展十字 ----------
function trNewX() {
  const x = app.tr.xc;
  const pool = BANK.xcross.map((q, i) => [q, i]).filter(([q]) => q.type === x.type);
  let cands = pool.filter(([, i]) => !x.used.has(i));
  if (!cands.length) { pool.forEach(([, i]) => x.used.delete(i)); cands = pool; }
  const [item, i] = cands[trRand(cands.length)];
  x.used.add(i);
  const scramble = item.s.split(" ");
  const st = app.tr.T.stateOf(scramble);
  x.cur = {
    n: ++x.n, i, item, scramble, st, pick: new Set(), verdict: null, first: null, input: "", msg: "", res: null, revealed: false,
    routes: item.routes.map((r) => { const mv = r.split(" "); return { moves: mv, ok: kpCheck(scramble, mv, item.slots) && mv.length === item.best }; }),
    construct: (() => { const mv = item.construct.split(" ").filter(Boolean); return { moves: mv, ok: kpCheck(scramble, mv, item.slots) && mv.length === item.k }; })(),
    cf: (() => { const parts = [item.crossFirst.cross, ...item.crossFirst.pairs.map((p) => p.moves)].map((s) => s.split(" ").filter(Boolean)); return { parts, ok: kpCheck(scramble, parts.flat(), item.slots) }; })(),
  };
  if (app.mode !== "trainer" || app.tr.tab !== "xcross") return;
  showPlayer();
  trViewX();
  renderTrainer();
}
function trXProgram(stages = [], title = "观察") {
  const cur = app.tr.xc.cur;
  const name = { X: "XCross", XX: "XXCross", XXX: "XXXCross" }[cur.item.type];
  return trBase({ id: `x:${cur.n}:${title}`, title: name, setup: cur.scramble, stages, hudStage: () => `${name}<span class="long"> · ${cur.item.k} 步内</span>` });
}
function trViewX() { loadProgram(trXProgram()); }
function trCheckXPick() {
  const x = app.tr.xc, cur = x.cur;
  const want = cur.item.slots;
  cur.verdict = cur.pick.size === want.length && want.every((k) => cur.pick.has(k));
  if (cur.first == null) { cur.first = cur.verdict; x.stats.n++; if (cur.verdict) x.stats.ok++; }
  renderTrainer();
}
function trCheckXSolution() {
  const cur = app.tr.xc.cur;
  cur.input = $("#tr-input") ? $("#tr-input").value : cur.input;
  const p = parseScramble(cur.input);
  if (p.error) { cur.msg = p.error; renderTrainer(); return; }
  if (!p.moves.length) { cur.msg = "先写下你的方案（可以用下面的按钮输入）。"; renderTrainer(); return; }
  const r = evalXCross(app.core, cur.st, p.moves);
  r.names = p.moves;
  const k = kpEval(cur.scramble, p.moves);
  r.kp = !!k && k.cross === r.cross && k.slots.join() === r.slots.join();
  cur.res = r; cur.msg = "";
  renderTrainer();
}

// ---------- 训练面板 ----------
function renderTrainer() {
  if (!app.tr || app.mode !== "trainer") return;
  const tab = app.tr.tab;
  const html = tab === "cross" ? trCrossHTML() : tab === "pair" ? trPairHTML() : trXHTML();
  const focusId = document.activeElement && document.activeElement.id;
  const caret = focusId === "tr-input" ? document.activeElement.selectionStart : null;
  $("#tr-body").innerHTML = html;
  if (focusId === "tr-input" && $("#tr-input")) { const el = $("#tr-input"); el.focus(); if (caret != null) el.setSelectionRange(caret, caret); }
  trSyncChips();
}
function trInputBlock(value, label, checkLabel, checkAct) {
  return `<label class="field-label" for="tr-input">${esc(label)}</label>
    <input id="tr-input" class="tr-input" type="text" spellcheck="false" autocomplete="off" autocapitalize="off" enterkeyhint="done" placeholder="例如：D' R2 F L' D" value="${esc(value)}">
    <div class="pad tr-pad" role="group" aria-label="输入转动（只记录，不会转动魔方）">${TR_PAD}</div>
    <div class="row-actions"><button type="button" class="btn" data-tr="back">⌫ 退格</button><button type="button" class="btn" data-tr="clear">清空</button><button type="button" class="btn btn-accent" data-tr="${checkAct}">${esc(checkLabel)}</button></div>`;
}
function trCrossHTML() {
  const c = app.tr.cross, cur = c.cur;
  const levels = Object.entries(TRAINER_TEXT.levels).map(([k, name]) => `<button type="button" role="tab" data-tr="level" data-level="${k}" aria-selected="${k === c.level}">${esc(name)}</button>`).join("");
  const dist = BANK.crossDistribution, total = Object.values(dist).reduce((a, b) => a + b, 0);
  const pct = (d) => `${((dist[d] / total) * 100).toFixed(1)}%`;
  const note = c.level === "rand" ? `${TRAINER_TEXT.levelNote.rand}按本站精确距离表，随机状态的十字最少 5、6、7 步分别占 ${pct(5)}、${pct(6)}、${pct(7)}。` : TRAINER_TEXT.levelNote[c.level];
  let h = `<div class="seg tr-levels" role="tablist" aria-label="难度">${levels}</div><p class="tr-note">${esc(note)}</p>
    <div class="tr-opts"><label class="tr-check"><input type="checkbox" data-tr-opt="timer"${c.timer ? " checked" : ""}> 15 秒观察倒计时</label><label class="tr-check"><input type="checkbox" data-tr-opt="onlyCross"${c.onlyCross ? " checked" : ""}> 只看白棱</label></div>`;
  if (!cur || c.loading) return h + `<p class="stage-empty">${c.loading ? "正在生成随机状态打乱…" : "正在准备题目…"}</p>`;
  h += `<div class="tr-q"><div class="tr-q-head"><b>第 ${cur.n} 题 · ${esc(cur.label)}</b><button type="button" class="btn" data-tr="cross-new">新题</button></div>
    <p class="verify-scr">打乱：<code>${esc(cur.scramble.join(" "))}</code></p>
    ${cur.timeLeft != null && !cur.res && !cur.opt ? `<p class="tr-timer" id="tr-timer">${trTimerText(cur)}</p>` : ""}${cur.covered ? `<div class="row-actions"><button type="button" class="btn" data-tr="uncover">显示魔方</button></div>` : ""}</div>`;
  h += trInputBlock(cur.input, "你的完整十字方案（只记录，不会转动魔方）", "检查", "cross-check");
  h += `<p class="hint" role="status">${esc(cur.msg || "")}</p>`;
  const g = cur.res;
  if (g) {
    const extra = g.done ? (g.extra === 0 ? "正好是最少步数！" : `最少 ${g.best} 步，多用 ${g.extra} 步。`) : `本题十字最少 ${g.best} 步。`;
    const counted = g.inputCount !== g.moves ? `（输入 ${g.inputCount} 步，相邻同一面合并后 ${g.moves} 步）` : "";
    h += `<div class="verify-row ${g.done ? "is-ok" : "is-bad"}"><b>${g.done ? "✓ 十字完成" : "✗ 十字还没完成"}</b><span>你的方案 ${g.moves} 步${counted}；${esc(extra)}${g.kp === g.done ? "（cubing.js 复算一致）" : "（cubing.js 复算结果不一致，请反馈）"}</span></div>
      <ul class="tr-edges">${g.edges.map((e) => `<li class="${e.status === "ok" ? "ok" : "bad"}${e.status === "misplaced" ? " wide" : ""}">${e.status === "ok" ? "✓" : "✗"} ${esc(e.label)}${e.status === "flipped" ? "：位置对，方向反了" : e.status === "misplaced" ? `：在${esc(e.where)}（应在${esc(EDGE_POS_LABEL[e.piece])}）` : ""}</li>`).join("")}</ul>
      ${g.dOffset ? `<p class="tr-tip">四条白棱都已在底面、白色朝下，只差把底层转 <code>${g.dOffset}</code> 就能和中心对齐。</p>` : ""}
      <div class="row-actions"><button type="button" class="btn" data-tr="cross-play-mine" data-prog="cross:${cur.n}:你的方案">▶ 播放你的方案</button>${cur.opt ? "" : '<button type="button" class="btn" data-tr="cross-reveal">揭晓最少步</button>'}</div>`;
  } else if (!cur.opt) h += `<div class="row-actions"><button type="button" class="btn" data-tr="cross-reveal">揭晓最少步</button></div>`;
  if (cur.opt) {
    const o = cur.opt;
    h += `<div class="tr-reveal"><p class="tr-reveal-head"><b>最少 ${o.length} 步</b><span>精确距离表：只用面转动、按 HTM 计，可以证明没有更短的十字。</span></p>
      ${o.sols.map((s, k) => `<div class="tr-sol"><span class="chips">${trChips(s.moves)}</span><button type="button" class="btn btn-sm" data-tr="cross-play" data-k="${k}" data-prog="cross:${cur.n}:${k ? `最短解 ${k + 1}` : "最少步十字"}">▶ 播放</button></div>${k === 0 && o.sols.length > 1 ? '<p class="fine">其他最短解（起手不同）：</p>' : ""}`).join("")}
      <p class="fine">本题共有 ${o.truncated ? `${o.count} 条以上` : `${o.count} 条`}最短解（同一面不连写、相对两面按固定先后计）。列出的每一条都在 cubing.js 中复算：${o.sols.every((s) => s.ok) ? "十字完成、步数正确" : "有一条没通过，请反馈"}。</p></div>`;
  }
  const S = c.stats;
  h += `<p class="fine">${esc(TRAINER_TEXT.crossRule)}</p><p class="tr-stats">本次练习：已答 ${S.n} 题，十字完成 ${S.done} 题${S.done ? `，完成的题平均多用 ${(S.extra / S.done).toFixed(1)} 步` : ""}（按每题第一次检查计；只记在本页，刷新即清零）。</p>${trVerifyLine()}`;
  return h;
}
function trPairHTML() {
  const pr = app.tr.pair, cur = pr.cur;
  let h = `<p class="tr-note">${esc(TRAINER_TEXT.pairIntro)}</p>`;
  if (!cur || pr.loading) return h + `<p class="stage-empty">${pr.loading ? "正在生成随机状态打乱…" : esc(pr.msg || "正在准备题目…")}</p>${pr.msg && !pr.loading ? '<div class="row-actions"><button type="button" class="btn" data-tr="pair-new">新题</button></div>' : ""}`;
  const q = cur.qs[cur.slot];
  h += `<div class="tr-q"><div class="tr-q-head"><b>第 ${cur.n} 题 · ${esc(cur.label)}</b><button type="button" class="btn" data-tr="pair-new">新题</button></div>
    <p class="verify-scr">打乱：<code>${esc(cur.scramble.join(" "))}</code></p>
    <p class="tr-cross">先做最少步十字（${cur.d} 步）：<span class="chips">${trChips(cur.cross)}</span></p></div>
    <p class="field-label">跟踪哪一组</p>
    <div class="seg tr-slots">${SLOT_KEYS.map((k) => `<button type="button" data-tr="pair-slot" data-slot="${k}" aria-pressed="${k === cur.slot}"${cur.qs[k] ? "" : ' disabled title="本题不考这一组"'}>${TR_SLOT_NAME[k]}<small>${SLOT_INFO[k].colors}</small></button>`).join("")}</div>
    ${SLOT_KEYS.some((k) => !cur.qs[k]) ? '<p class="fine">灰色的组本题不出题：十字做完后它卡在别的槽里（展开图看不清），或者角块、棱块都已在自己的槽里。</p>' : ""}
    <p class="tr-ask">按上面的十字做完后，<b>${esc(trPairName(cur.slot))}</b>（${TR_SLOT_NAME[cur.slot]}这一组）在哪？</p>
    <p class="fine">${esc(TRAINER_TEXT.pairNet)}</p>
    <div class="tr-options">${q.options.map((o, i) => {
      const cls = cur.answer == null ? "" : o.correct ? " is-right" : i === cur.answer ? " is-wrong" : " is-dim";
      return `<button type="button" class="tr-opt${cls}" data-tr="pair-pick" data-i="${i}"${cur.answer != null ? " disabled" : ""}><span class="tr-opt-k">${"ABCD"[i]}${cur.answer != null && o.correct ? " ✓" : cur.answer === i && !o.correct ? " ✗" : ""}</span>${netDiagram(o.moves, { show: trPairShow(cur.slot), label: `选项 ${"ABCD"[i]}` })}</button>`;
    }).join("")}</div>`;
  if (cur.answer != null) {
    const right = q.options[cur.answer].correct;
    const d = cur.desc;
    h += `<div class="verify-row ${right ? "is-ok" : "is-bad"}"><b>${right ? "✓ 预判正确" : "✗ 不对"}</b><span>${right ? "" : esc(q.options[cur.answer].why) + " "}正确答案是 ${"ABCD"[q.answer]}。十字做完后——${esc(d.solved ? d.text : `角块：${d.corner}；棱块：${d.edge}`)}。</span></div>
      ${cur.caseId ? `<p class="tr-tip">把这个槽转到右前方看，这一组是 <b>${esc(cur.caseId)}</b> 情况。<button type="button" class="link-btn" data-lib-goto="${esc(cur.caseId)}">在公式库中查看 →</button></p>` : d.solved ? '<p class="tr-tip">这一组在十字做完时刚好已经配好：这就是“十字后顺带完成的组”。</p>' : ""}
      <div class="row-actions"><button type="button" class="btn btn-accent" data-tr="pair-play" data-prog="pair:${cur.n}:${cur.slot}:cross">▶ 播放十字，验证这一组的位置</button>${cur.follow ? `<button type="button" class="btn" data-tr="pair-follow" data-prog="pair:${cur.n}:${cur.slot}:follow">▶ 接着做这一组（${esc(cur.follow.id)}）</button>` : ""}</div>
      ${cur.follow ? `<p class="fine">“接着做”：十字之后把这个槽转到右前，${cur.follow.auf.length ? `先转 <code>${cur.follow.auf.join(" ")}</code> 调整顶层，` : ""}再用公式库里 ${esc(cur.follow.id)} 的公式 <code>${esc(cur.follow.alg)}</code>，最后整体转回。${cur.follow.ok ? "已用 cubing.js 复算：十字保持、这一组归位。" : "cubing.js 复算未通过，请反馈。"}</p>` : ""}`;
  }
  const S = pr.stats;
  h += `<p class="fine">十字是本题的最少步解（精确距离表），${cur.crossOk ? "已用 cubing.js 复算" : "cubing.js 复算未通过"}。四个选项都是真实状态：正确项是打乱后做完这个十字的样子，其余是常见的算错（比如漏算一步、方向做反）。</p><p class="tr-stats">本次练习：已答 ${S.n} 题，答对 ${S.ok} 题（只记在本页）。</p>${trVerifyLine()}`;
  return h;
}
function trXHTML() {
  const x = app.tr.xc, cur = x.cur;
  const types = [["X", 1], ["XX", 2], ["XXX", 3]];
  let h = `<div class="seg tr-levels" role="tablist" aria-label="题型">${types.map(([k, n]) => `<button type="button" role="tab" data-tr="x-type" data-type="${k}" aria-selected="${k === x.type}">${k}Cross<small>+${n} 组</small></button>`).join("")}</div>
    <p class="tr-note">${esc(TRAINER_TEXT.xcIntro)}</p>`;
  if (!cur) return h + '<p class="stage-empty">正在准备题目…</p>';
  const it = cur.item, N = it.n;
  const nm = (T) => T.map((k) => TR_SLOT_NAME[k]).join(" + ");
  h += `<div class="tr-q"><div class="tr-q-head"><b>第 ${cur.n} 题 · 题库 ${esc(it.id)}</b><button type="button" class="btn" data-tr="x-new">新题</button></div>
    <p class="verify-scr">打乱：<code>${esc(cur.scramble.join(" "))}</code></p>
    <p class="tr-ask">在 <b>${it.k} 步</b>之内（只用面转动），十字最多能和 <b>${N} 组</b>一起完成——是哪${N === 1 ? "一组" : "几组"}？</p></div>
    <div class="seg tr-slots" role="group" aria-label="选择槽位">${SLOT_KEYS.map((k) => `<button type="button" data-tr="x-slot" data-slot="${k}" aria-pressed="${cur.pick.has(k)}">${TR_SLOT_NAME[k]}<small>${SLOT_INFO[k].colors}</small></button>`).join("")}</div>
    <div class="row-actions"><button type="button" class="btn btn-accent" data-tr="x-check">检查</button><span class="fine">已选 ${cur.pick.size} 组</span></div>`;
  if (cur.verdict != null) {
    const feas = Object.entries(it.L).filter(([, v]) => v != null).map(([k, v]) => [k.split("+"), v]).sort((a, b) => b[0].length - a[0].length || a[1] - b[1]);
    h += `<div class="verify-row ${cur.verdict ? "is-ok" : "is-bad"}"><b>${cur.verdict ? "✓ 找对了" : "✗ 不对"}</b><span>答案：${esc(nm(it.slots))}，十字 + 这${N === 1 ? "一组" : ` ${N} 组`}最少 ${it.best} 步。</span></div>
      <ul class="tr-feas">${feas.map(([T, v]) => `<li${T.length === N ? ' class="is-key"' : ""}><span>十字 + ${esc(nm(T))}</span><b>${v} 步</b></li>`).join("")}<li class="is-none"><span>其余组合</span><b>${it.k} 步内做不到</b></li></ul>
      <p class="fine">每种组合都在 ${it.k} 步内穷尽搜索过：列出的是最少步数，“做不到”也是搜索穷尽后的结论。单独的十字最少 ${it.dc} 步。</p>`;
  }
  h += trInputBlock(cur.input, `你的 ${{ X: "XCross", XX: "XXCross", XXX: "XXXCross" }[it.type]} 方案（可选，只记录）`, "检查方案", "x-sol");
  h += `<p class="hint" role="status">${esc(cur.msg || "")}</p>`;
  const r = cur.res;
  if (r) {
    const good = r.cross && r.slots.length >= N;
    const what = !r.cross ? "十字没有完成" : r.slots.length ? `十字 + ${nm(r.slots)}（${r.slots.length} 组）完成` : "只完成了十字，没有带上 F2L 组";
    h += `<div class="verify-row ${good ? "is-ok" : "is-bad"}"><b>${good ? "✓ 方案有效" : "✗ 还不够"}</b><span>${esc(what)}；共 ${r.moves} 步。本题十字 + ${N} 组最少 ${it.best} 步${good && r.moves === it.best ? "——你找到了最少步！" : ""}。${r.kp ? "（cubing.js 复算一致）" : "（cubing.js 复算结果不一致，请反馈）"}</span></div>
      <div class="row-actions"><button type="button" class="btn" data-tr="x-play-mine" data-prog="x:${cur.n}:你的方案">▶ 播放你的方案</button></div>`;
  }
  if (!cur.revealed) h += `<div class="row-actions"><button type="button" class="btn" data-tr="x-reveal">揭晓路线</button></div>`;
  else {
    const cf = it.crossFirst, con = cur.construct, gap = con.moves.length - it.best;
    const count = it.optimalCount === "64+" ? "64 条以上" : `${it.optimalCount} 条`;
    h += `<div class="tr-reveal"><p class="tr-reveal-head"><b>全局最少 ${it.best} 步：十字 + ${esc(nm(it.slots))}</b><span>在 ${it.k} 步内穷尽搜索：没有更短的方案能同时完成十字和这几组（只用面转动，按 HTM 计）。共 ${count}最少步路线，下面列出起手不同的${cur.routes.length > 1 ? "几" : "一"}条。</span></p>
      ${cur.routes.map((rt, k) => `<div class="tr-sol"><span class="chips">${trChips(rt.moves)}</span><button type="button" class="btn btn-sm" data-tr="x-play" data-k="${k}" data-prog="x:${cur.n}:路线 ${k + 1}">▶ 播放</button></div>`).join("")}
      <p class="tr-reveal-head"><b>出题用的构造路线：${con.moves.length} 步</b><span>题目是从“十字 + 这几组已完成”反向打乱 ${it.k} 步得到的，把这 ${it.k} 步倒过来就是下面这条。它只保证题目有解，不保证最短${gap > 0 ? `——本题它比全局最少多 ${gap} 步` : "；本题它正好也是最少步数"}。</span></p>
      <div class="tr-sol"><span class="chips">${trChips(con.moves)}</span><button type="button" class="btn btn-sm" data-tr="x-play-con" data-prog="x:${cur.n}:构造路线">▶ 播放</button></div>
      <p class="tr-reveal-head"><b>对照：先十字、再逐组插入，共 ${cf.total} 步</b><span>最少步十字 ${cf.crossLen} 步，再用本站 F2L 表把这几组逐个插入（本站求解器的做法，不是最少步）。一起规划省 ${cf.total - it.best} 步。</span></p>
      <div class="tr-sol"><span class="chips">${trChips(cur.cf.parts.flat())}</span><button type="button" class="btn btn-sm" data-tr="x-play-cf" data-prog="x:${cur.n}:对照">▶ 播放</button></div>
      <p class="fine">${cur.routes.every((rt) => rt.ok) && con.ok && cur.cf.ok ? "以上每条路线都已在 cubing.js 中复算：十字和这几组完成，步数与标注一致。" : "有路线没有通过 cubing.js 复算，请反馈。"}</p></div>`;
  }
  const S = x.stats;
  h += `<details class="tr-notes"><summary>XCross 怎么理解</summary><ul>${TRAINER_TEXT.xcNotes.map((t) => `<li>${esc(t)}</li>`).join("")}</ul></details>
    <p class="tr-stats">本次练习：已答 ${S.n} 题，找对 ${S.ok} 题（按每题第一次检查计；只记在本页）。</p>${trVerifyLine()}`;
  return h;
}
// 当前装进播放器的是哪一段：给对应的播放按钮加标记
function trSyncChips() {
  const id = app.prog ? app.prog.id : "";
  $$("#tr-body [data-prog]").forEach((b) => b.classList.toggle("is-on", b.dataset.prog === id));
}
function trClick(t) {
  const tr = app.tr;
  if (!tr) return;
  if (t.dataset.trTab) { trShowTab(t.dataset.trTab); return; }
  const act = t.dataset.tr;
  const input = $("#tr-input");
  if (act === "key" && input) { input.value = (input.value.trim() ? input.value.trim() + " " : "") + t.dataset.key; trSaveInput(); return; }
  if (act === "back" && input) { input.value = input.value.trim().split(/\s+/).slice(0, -1).join(" "); trSaveInput(); return; }
  if (act === "clear" && input) { input.value = ""; trSaveInput(); return; }
  const c = tr.cross, pr = tr.pair, x = tr.xc;
  switch (act) {
    case "level": c.level = t.dataset.level; trNewCross(); return;
    case "cross-new": trNewCross(); return;
    case "cross-check": trCheckCross(); return;
    case "cross-reveal": trRevealCross(); return;
    case "uncover": trUncover(); renderTrainer(); return;
    case "cross-play-mine": trPlay(trCrossProgram(simplifyNames(c.cur.res.names), "你的方案", c.cur.res.done ? "十字完成" : "十字还没完成")); return;
    case "cross-play": { const k = Number(t.dataset.k); trPlay(trCrossProgram(c.cur.opt.sols[k].moves, k ? `最短解 ${k + 1}` : "最少步十字", c.cur.opt.sols[k].ok ? "十字完成，已由 cubing.js 复核" : "cubing.js 复核未通过")); return; }
    case "pair-new": trNewPair(); return;
    case "pair-slot": if (pr.cur.qs[t.dataset.slot]) { pr.slot = pr.cur.slot = t.dataset.slot; pr.cur.answer = null; pr.cur.follow = undefined; trViewPair(); renderTrainer(); } return;
    case "pair-pick": trPickPair(Number(t.dataset.i)); return;
    case "pair-play": { const p = trPairProgram([{ id: "cross", title: "十字", short: "十字", steps: [{ moves: pr.cur.cross }] }], "cross"); p.doneText = "十字完成，看这一组在哪"; p.doneSub = pr.cur.crossOk ? "十字已由 cubing.js 复核" : "cubing.js 复核未通过"; trPlay(p); return; }
    case "pair-follow": trPlayPairFollow(); return;
    case "x-type": x.type = t.dataset.type; trNewX(); return;
    case "x-new": trNewX(); return;
    case "x-slot": { const k = t.dataset.slot; if (x.cur.pick.has(k)) x.cur.pick.delete(k); else x.cur.pick.add(k); renderTrainer(); return; }
    case "x-check": trCheckXPick(); return;
    case "x-sol": trCheckXSolution(); return;
    case "x-reveal": x.cur.revealed = true; renderTrainer(); return;
    case "x-play-mine": { const r = x.cur.res; const p = trXProgram([{ id: "p", title: "你的方案", short: "你的方案", steps: [{ moves: r.simplified }] }], "你的方案"); p.doneText = "你的方案执行完毕"; p.doneSub = r.cross ? (r.slots.length ? `十字 + ${r.slots.length} 组完成` : "只完成了十字") : "十字没有完成"; trPlay(p); return; }
    case "x-play": { const k = Number(t.dataset.k), rt = x.cur.routes[k]; const p = trXProgram([{ id: "p", title: `最少步路线 ${k + 1}`, short: `最少步路线 ${k + 1}`, steps: [{ moves: rt.moves }] }], `路线 ${k + 1}`); p.doneText = `十字 + ${x.cur.item.slots.length} 组完成`; p.check = { ok: rt.ok }; trPlay(p); return; }
    case "x-play-con": { const con = x.cur.construct; const p = trXProgram([{ id: "p", title: "构造路线", short: "构造路线", steps: [{ moves: con.moves }] }], "构造路线"); p.doneText = `十字 + ${x.cur.item.slots.length} 组完成`; p.check = { ok: con.ok }; trPlay(p); return; }
    case "x-play-cf": {
      const it = x.cur.item, parts = x.cur.cf.parts;
      const stages = [{ id: "cross", title: "最少步十字", short: "十字", steps: [{ moves: parts[0] }] }, ...it.crossFirst.pairs.map((pp, i) => ({ id: `pair${i}`, title: `插入${TR_SLOT_NAME[pp.slot]}这一组`, short: TR_SLOT_NAME[pp.slot], steps: [{ moves: parts[i + 1] }] }))];
      const p = trXProgram(stages, "对照"); p.doneText = "先十字再插入：完成"; p.check = { ok: x.cur.cf.ok }; trPlay(p); return;
    }
  }
}
function trSaveInput() {
  const el = $("#tr-input");
  if (!el || !app.tr) return;
  const cur = app.tr.tab === "cross" ? app.tr.cross.cur : app.tr.tab === "xcross" ? app.tr.xc.cur : null;
  if (cur) cur.input = el.value;
}
document.addEventListener("input", (e) => { if (e.target.id === "tr-input") trSaveInput(); });
// 手机上吸顶的 3D 区约占 60% 屏高，再加上软键盘，训练题的输入框会没地方露出来：输入时让 3D 区随页面滚走（只改定位方式，布局高度不变）。
// 输入结束后不马上恢复吸顶——那样 3D 区会突然盖住刚出来的检查结果，紧接着的一次点按也可能点到 3D 区上；
// 等页面滚回 3D 区的原位再恢复（此时看起来没有任何变化），或者在点播放、换题时把 3D 区滚回视野。
const playerEl = $(".player");
const isTyping = () => document.body.classList.contains("is-typing");
function restickIfInView() {
  if (!isTyping() || document.activeElement === $("#tr-input")) return;
  if (playerEl.getBoundingClientRect().top >= -1) document.body.classList.remove("is-typing");
}
function showPlayer() {
  if (!isTyping()) return;
  if (document.activeElement === $("#tr-input")) document.activeElement.blur();
  window.scrollTo({ top: Math.max(0, playerEl.getBoundingClientRect().top + window.scrollY), behavior: reduceMotion ? "auto" : "smooth" });
  restickIfInView();
}
document.addEventListener("focusin", (e) => { if (e.target.id === "tr-input") document.body.classList.add("is-typing"); });
document.addEventListener("focusout", (e) => { if (e.target.id === "tr-input") setTimeout(restickIfInView, 0); });
window.addEventListener("scroll", restickIfInView, { passive: true });
// 转动按钮、退格、清空不抢输入框的焦点：软键盘开着就继续开着，没开也不会弹出来
document.addEventListener("mousedown", (e) => { if (e.target.closest && e.target.closest('[data-tr="key"], [data-tr="back"], [data-tr="clear"]')) e.preventDefault(); });
document.addEventListener("change", (e) => {
  const opt = e.target.dataset && e.target.dataset.trOpt;
  if (!opt || !app.tr) return;
  const c = app.tr.cross;
  c[opt] = e.target.checked;
  if (opt === "onlyCross" && app.prog && app.prog.id.startsWith("cross:")) { app.prog.show = c.onlyCross ? SHOW.cross : null; applyStickering(); }
  if (opt === "timer") { if (c.timer && c.cur && !c.cur.res && !c.cur.opt) trStartTimer(); else if (!c.timer) { trStopTimer(); if (c.cur) c.cur.timeLeft = null; trUncover(); } renderTrainer(); }
});
document.addEventListener("keydown", (e) => {
  if (e.target.id !== "tr-input" || e.key !== "Enter") return;
  e.preventDefault();
  trSaveInput();
  if (app.tr.tab === "cross") trCheckCross(); else trCheckXSolution();
});

// ---------------------------------------------------------------- 事件
document.addEventListener("click", (e) => {
  const t = e.target.closest("button, [data-seek]");
  if (!t) return;
  if (t.dataset.seek != null) { seek(Number(t.dataset.seek)); return; }
  if (t.dataset.libMethod) { libSetMethod(t.dataset.libMethod); return; }
  if (t.dataset.libSet) { libSetSet(t.dataset.libSet); return; }
  if (t.dataset.libGroup) { app.lib.group = t.dataset.libGroup; renderLibPane(); return; }
  if (t.dataset.libCase) { libOpen(t.dataset.libCase); return; }
  if (t.dataset.libGoto) { libGoto(t.dataset.libGoto); return; }
  if (t.dataset.trTab || t.dataset.tr) { trClick(t); return; }
  if (t.dataset.method) { setMethod(t.dataset.method); return; }
  if (t.dataset.mode) { setMode(t.dataset.mode); return; }
  if (t.dataset.example != null) { loadExample(Number(t.dataset.example)); return; }
  if (t.dataset.turn) { freeTurn(t.dataset.turn); return; }
  if (t.dataset.freeSolve) {
    const moves = simplifyNames(app.free.moves);
    if (!moves.length) { $("#free-moves").textContent = "魔方现在是还原状态，先拧几下再求解。"; return; }
    app.method = t.dataset.freeSolve;
    setMode("solve").then(() => {
      $("#scramble-input").value = moves.join(" ");
      startSolve(moves, "free", `打乱来自自由探索（${moves.length} 步）`);
    });
  }
});
$("#btn-play").addEventListener("click", () => (app.playing ? (pause(), render()) : play()));
$("#btn-next").addEventListener("click", () => { pause(); stepForward(); });
$("#btn-prev").addEventListener("click", () => { pause(); stepBack(); });
$("#btn-reset").addEventListener("click", () => seek(0));
$("#btn-next-stage").addEventListener("click", () => { const b = app.stageBounds.find((x) => x.end > app.pos && x.end > x.start); seek(b ? b.end : app.flat.length); });
$("#btn-prev-stage").addEventListener("click", () => { const bs = app.stageBounds.filter((x) => x.start < app.pos && x.end > x.start); const b = bs[bs.length - 1]; seek(b ? b.start : 0); });
$("#speed").addEventListener("change", (e) => { app.speed = Number(e.target.value); });
$("#pause-at-stage").addEventListener("change", (e) => { app.opts.pauseAtStage = e.target.checked; });
$("#btn-view").addEventListener("click", () => {
  app.userMovedCamera = false;
  if (progMode()) { view.look(app.prog && app.prog.cam ? app.prog.cam : "home"); return; }
  const r = app.results[app.method];
  const st = r && app.mode !== "free" ? stageAt(app.pos) : null;
  view.look(st && app.pos < app.flat.length ? METHODS[app.method].stages[r.res.stages[st.si].id].cam : "home");
});
$("#btn-highlight").addEventListener("click", (e) => { app.opts.highlight = !app.opts.highlight; e.currentTarget.setAttribute("aria-pressed", String(app.opts.highlight)); applyStickering(); });
$("#btn-follow").addEventListener("click", (e) => {
  app.opts.follow = !app.opts.follow;
  e.currentTarget.setAttribute("aria-pressed", String(app.opts.follow));
  if (!app.opts.follow) return;
  app.userMovedCamera = false; lastStageForCam = null;
  if (progMode() && app.prog) view.look(app.prog.cam || "home");
  render();
});
// 时间线拖动
(() => {
  const tl = $("#timeline");
  let dragging = false;
  const at = (ev) => { const r = tl.getBoundingClientRect(); return Math.round(((ev.clientX - r.left) / r.width) * app.flat.length); };
  tl.addEventListener("pointerdown", (ev) => { if (!app.flat.length) return; dragging = true; tl.setPointerCapture(ev.pointerId); seek(at(ev)); });
  tl.addEventListener("pointermove", (ev) => { if (dragging) seek(at(ev)); });
  tl.addEventListener("pointerup", () => (dragging = false));
  tl.addEventListener("keydown", (ev) => {
    if (ev.key === "ArrowRight") { ev.preventDefault(); seek(app.pos + 1); }
    if (ev.key === "ArrowLeft") { ev.preventDefault(); seek(app.pos - 1); }
  });
})();
// 键盘
document.addEventListener("keydown", (e) => {
  const tag = e.target && e.target.tagName;
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(tag) || e.ctrlKey || e.metaKey || e.altKey) return;
  if (app.mode === "free") {
    const k = e.key.toUpperCase();
    if (FACE_BTNS.includes(k)) { e.preventDefault(); freeTurn(e.shiftKey ? k + "'" : k); }
    return;
  }
  if (e.key === " ") { e.preventDefault(); app.playing ? (pause(), render()) : play(); }
  else if (e.key === "ArrowRight" && e.target.id !== "timeline") { e.preventDefault(); pause(); stepForward(); }
  else if (e.key === "ArrowLeft" && e.target.id !== "timeline") { e.preventDefault(); pause(); stepBack(); }
  else if (e.key === "ArrowDown") { e.preventDefault(); $("#btn-next-stage").click(); }
  else if (e.key === "ArrowUp") { e.preventDefault(); $("#btn-prev-stage").click(); }
  else if (e.key === "Home") { e.preventDefault(); seek(0); }
  else if (e.key === "End") { e.preventDefault(); seek(app.flat.length); }
});
// 自由探索按钮
$("#free-undo").addEventListener("click", async () => { if (!app.free.moves.length) return; const m = app.free.moves.pop(); renderFree(); await view.animate(invertNames([m])[0], 200); });
$("#free-reset").addEventListener("click", () => { app.free.moves = []; view.setMoves([]); renderFree(); });
$("#free-scramble").addEventListener("click", async (e) => {
  const b = e.currentTarget; b.disabled = true; b.textContent = "生成中…";
  const r = await randomScramble();
  b.disabled = false; b.textContent = "随机打乱";
  app.free.moves = r.text.split(" ");
  view.setMoves(app.free.moves);
  renderFree();
});
// 通用求解
$("#solve-random").addEventListener("click", async (e) => {
  const b = e.currentTarget; b.disabled = true; b.textContent = "生成中…";
  const r = await randomScramble();
  b.disabled = false; b.textContent = "随机打乱";
  $("#scramble-input").value = r.text;
  $("#solve-msg").textContent = r.kind;
  startSolve(r.text.split(" "), "solve", r.kind);
});
$("#solve-go").addEventListener("click", () => {
  const p = parseScramble($("#scramble-input").value);
  if (p.error) { $("#solve-msg").textContent = p.error; return; }
  if (!p.moves.length) { $("#solve-msg").textContent = "请先输入打乱公式，或点“随机打乱”。"; return; }
  startSolve(p.moves, "solve", `自定义打乱（${p.moves.length} 步）`);
});
$("#scramble-input").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("#solve-go").click(); } });
// 拖动贴纸转层（仅自由探索）
view.enableDragTurns((name) => freeTurn(name));

// ---------------------------------------------------------------- 对比区
function renderCompare() {
  const S = STATS.perMethod;
  $("#compare-grid").innerHTML = METHOD_KEYS.map((k) => {
    const m = METHODS[k];
    const st = Object.entries(m.stages);
    return `<article class="cmp cmp-${k}">
      <header><b>${m.name}</b><span>${esc(m.en)}</span></header>
      <ol>${st.map(([id, s]) => `<li><span>${esc(s.short)}</span><em>${S[k].stages[id] != null ? S[k].stages[id].toFixed(1) : "–"}</em></li>`).join("")}</ol>
      <p class="cmp-total"><b>${S[k].mean.toFixed(1)}</b> 步<small>本页求解器在 ${STATS.samples} 个随机状态上的平均（95% 不超过 ${S[k].p95} 步）</small></p>
    </article>`;
  }).join("");
  $("#truth-stats").textContent = `发布前，三种方法各在 ${STATS.samples} 个均匀随机合法状态上求解，并在 cubing.js 中逐阶段复核：失败 ${STATS.failures} 次。OLL ${STATS.ollClasses} 种、PLL ${STATS.pllClasses} 种情况都由程序枚举，确认公式表全覆盖。`;
}
renderCompare();

// ---------------------------------------------------------------- 启动
const coreReady = (async () => {
  try {
    app.kp = await cube3x3x3.kpuzzle();
    app.core = new CubeCore(app.kp);
    app.verifier = makeVerifier(app.kp);
  } catch (e) { console.error(e); }
})();
(async () => {
  await coreReady;
  await setMode(app.mode); // 加载期间用户可能已切换模式
  // 预热 worker（不阻塞）
  setTimeout(() => getWorker().catch(() => {}), 1500);
})();
