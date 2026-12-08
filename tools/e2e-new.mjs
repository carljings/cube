// 公式库 + 十字训练的端到端复核（真实 Chrome，WebGL；在生产同款 CSP 响应头下运行）：
//  1) 公式库：六个集合的情况数、分组筛选、逐个打开每个情况（真实鼠标点击 / 触控点按），页面内 cubing.js 复核通过，
//     跳到末尾时 3D 网格反推的状态 == cubing.js 状态，且终点达成该集合的目标；抽样实际播放动画。
//  2) 十字训练：规划十字（最少步、合并显示、任意有效的更长方案、未完成、非法输入、空输入、按钮输入、回车检查、揭晓、播放、倒计时遮盖、只看白棱）、
//     跟踪一组（答错 / 答对、播放验证、接着做这一组、换组、跳到公式库）、扩展十字（三种题型的选组判定、方案判定、三种路线播放）。
//  3) 每次点击前确认点到的就是目标元素（没被吸顶区或说明卡挡住）；手机尺寸检查横向不溢出；控制台零报错。
// 用法：node tools/e2e-new.mjs <URL> <截图目录>   （CHROME_PROFILE 指定临时浏览器配置目录）
import puppeteer from "puppeteer-core";
import { mkdirSync, writeFileSync } from "node:fs";

const BASE = process.argv[2] || "http://127.0.0.1:4180/cube/";
const OUT = process.argv[3] || "reports/shots-new";
const ONLY = process.env.ONLY || "all";
mkdirSync(OUT, { recursive: true });
const log = [];
const fail = [];
const note = (...a) => { const s = a.join(" "); log.push(s); console.log(s); };
const expect = (cond, what) => { if (!cond) { fail.push(what); note("✗", what); } else note("✓", what); return !!cond; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const EXPECT_COUNT = { F2L: 41, OLL: 57, PLL: 21, CMLL: 42, LBL: 10, LSE: 3 };
const SET_METHOD = { F2L: "cfop", OLL: "cfop", PLL: "cfop", CMLL: "roux", LSE: "roux", LBL: "lbl" };

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME || "/usr/bin/google-chrome", headless: true,
  userDataDir: process.env.CHROME_PROFILE || "../work/chrome-profile-e2e",
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--lang=zh-CN"],
});

function harness(page, mobile, name) {
  const ev = (fn, ...a) => page.evaluate(fn, ...a);
  // 截图前等页面上的 CSS 过渡 / 动画放完：无 GPU 的无头 Chrome 出帧很慢，过渡可能还停在起点，截到的选中态会是旧的
  const shot = async (n) => {
    await sleep(600);
    await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running" && a.playState !== "pending"), { timeout: 15000 }).catch(() => note("  （截图前仍有未结束的 CSS 动画）"));
    await page.screenshot({ path: `${OUT}/${name}-${n}.png` }); note("  截图", `${name}-${n}`);
  };
  const idle = () => page.waitForFunction(() => !window.__cube.view.anim && !window.__cube.app.playing, { timeout: 90000 });
  const render = () => ev(() => window.__cube.checkRender().same);
  // 把元素滚到可见处（手机：吸顶 3D 区下方的中间；桌面：面板中间），确认中心点命中它本身，再用鼠标点击或手指点按
  // 页面可能正在平滑滚动（例如点播放后把 3D 区滚回视野）：等滚动停下再算坐标
  const settle = () => page.waitForFunction(() => new Promise((res) => { const y0 = window.scrollY; requestAnimationFrame(() => requestAnimationFrame(() => res(window.scrollY === y0))); }), { timeout: 10000, polling: 50 }).catch(() => {});
  async function act(sel, { reveal = true } = {}) {
    await page.waitForSelector(sel, { timeout: 30000 });
    await settle();
    const info = await page.$eval(sel, (el, mobile, reveal) => {
      if (reveal) {
        if (mobile) {
          const player = document.querySelector(".player");
          const top = getComputedStyle(player).position === "sticky" ? player.getBoundingClientRect().height : 0;
          const r = el.getBoundingClientRect();
          window.scrollBy(0, r.top - (top + (window.innerHeight - top) / 2 - r.height / 2));
        } else el.scrollIntoView({ block: "center" });
      }
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      const hit = document.elementFromPoint(x, y);
      return { x, y, ok: !!hit && (hit === el || el.contains(hit)), hit: hit ? hit.outerHTML.slice(0, 90) : String(hit), disabled: !!el.disabled };
    }, mobile, reveal);
    if (!info.ok) { expect(false, `点击 ${sel}：中心点被其他元素挡住（${info.hit}）`); return false; }
    if (mobile) await page.touchscreen.tap(info.x, info.y); else await page.mouse.click(info.x, info.y);
    await sleep(60);
    return true;
  }
  const setInput = async (text) => {
    await page.$eval("#tr-input", (el) => { el.value = ""; });
    await page.focus("#tr-input");
    if (text) await page.keyboard.type(text, { delay: 2 });
  };
  const text = (sel) => ev((s) => { const e = document.querySelector(s); return e ? e.textContent.replace(/\s+/g, " ").trim() : null; }, sel);
  // 播放器当前程序走到末尾后的状态（cubing.js KPuzzle）：十字、四个槽、各集合目标
  const finalState = () => ev(() => {
    const a = window.__cube.app;
    const names = [...a.prog.setup, ...a.flat.map((x) => x.name)];
    const d = a.kp.defaultPattern().applyAlg(names.join(" ")).patternData;
    const eOk = (i) => d.EDGES.pieces[i] === i && d.EDGES.orientation[i] === 0, cOk = (i) => d.CORNERS.pieces[i] === i && d.CORNERS.orientation[i] === 0;
    const ctr = d.CENTERS.pieces.every((x, i) => x === i);
    const SLOT = { FR: [8, 4], FL: [9, 5], BR: [10, 7], BL: [11, 6] };
    const cross = ctr && [4, 5, 6, 7].every(eOk);
    const slots = Object.keys(SLOT).filter((k) => eOk(SLOT[k][0]) && cOk(SLOT[k][1]));
    const f2l = cross && slots.length === 4;
    const ll = [0, 1, 2, 3].every((i) => d.EDGES.orientation[i] === 0 && d.CORNERS.orientation[i] === 0);
    const solved = f2l && [0, 1, 2, 3].every(eOk) && [0, 1, 2, 3].every(cOk);
    const blocks = d.CENTERS.pieces[1] === 1 && d.CENTERS.pieces[3] === 3 && [7, 9, 11, 5, 8, 10].every(eOk) && [5, 6, 4, 7].every(cOk);
    return { cross, slots, f2l, oll: f2l && ll, solved, cmll: blocks && [0, 1, 2, 3].every(cOk) };
  });
  return { ev, shot, idle, render, act, setInput, text, finalState };
}

async function openPage(vp, name) {
  const page = await browser.newPage();
  await page.setViewport(vp);
  const errors = [], warnings = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); else if (m.type() === "warning") warnings.push(m.text()); });
  page.on("pageerror", (e) => errors.push("[pageerror] " + String((e && e.stack) || e)));
  // cubing.js 0.66.1 启动打乱 Worker 时先试 import.meta.resolve 得到的未带哈希的地址，失败后改用打包后的地址——旧版站点同样如此（已在本地旧版构建上复现）。
  // 只把这一条已知的探测请求记为说明，其余任何失败的请求都算报错。
  const KNOWN_PROBE = /\/cube\/assets\/search-worker-entry\.js$/;
  page.on("requestfailed", (r) => (KNOWN_PROBE.test(r.url()) ? warnings : errors).push(`[requestfailed] ${r.url()} ${r.failure() && r.failure().errorText}`));
  await page.goto(BASE, { waitUntil: "networkidle0", timeout: 90000 });
  await page.waitForFunction(() => window.__cube && window.__cube.app.results.cfop && window.__cube.app.results.cfop.check, { timeout: 90000 });
  await sleep(500);
  return { page, errors, warnings, name };
}

// ======================= 公式库 =======================
async function libraryFlow(page, mobile, name) {
  const H = harness(page, mobile, name);
  await page.evaluate(() => window.scrollTo(0, 0));
  await H.act('.modes [data-mode="library"]', { reveal: false });
  await page.waitForFunction(() => window.__cube.app.prog && window.__cube.app.prog.kind === "library", { timeout: 60000 });
  await sleep(300);
  expect((await H.ev(() => window.__cube.app.prog.id)) === "lib:F2L:F2L 1", `${name} 公式库：默认打开 CFOP · F2L 1`);
  expect((await H.text('#lib-grid [data-lib-case="F2L 13"] b')) === "13", `${name} F2L 小图标签为“13”（不是“2L 13”）`);
  await H.shot("lib-01-f2l");
  const sampleEvery = mobile ? 5 : 1;
  for (const set of ["F2L", "OLL", "PLL", "CMLL", "LSE", "LBL"]) {
    const m = SET_METHOD[set];
    await H.act(`#lib-methods [data-lib-method="${m}"]`);
    await sleep(150);
    if (await page.$(`#lib-sets [data-lib-set="${set}"]`)) { if (!(await H.ev((s) => document.querySelector(`#lib-sets [data-lib-set="${s}"]`).closest("[hidden]"), set))) await H.act(`#lib-sets [data-lib-set="${set}"]`); }
    await sleep(200);
    const ids = await H.ev(() => Array.from(document.querySelectorAll("#lib-grid [data-lib-case]"), (b) => b.dataset.libCase));
    expect(ids.length === EXPECT_COUNT[set] && new Set(ids).size === ids.length, `${name} ${set}：网格有 ${ids.length} 个互不相同的情况（应为 ${EXPECT_COUNT[set]}）`);
    let opened = 0, okCheck = 0, okRender = 0, okGoal = 0, okCard = 0;
    const bad = [];
    for (const [i, id] of ids.entries()) {
      if (i % sampleEvery && i !== ids.length - 1) continue;
      if (!(await H.act(`#lib-grid [data-lib-case="${id}"]`))) { bad.push(`${id}:遮挡`); continue; }
      try { await page.waitForFunction((want) => window.__cube.app.prog && window.__cube.app.prog.id === want, { timeout: 15000 }, `lib:${set}:${id}`); }
      catch { bad.push(`${id}:没打开`); continue; }
      opened++;
      const st = await H.ev(() => { const a = window.__cube.app; return { ok: !!(a.prog.check && a.prog.check.ok), card: document.querySelector("#lib-card").dataset.prog === a.prog.id, sel: document.querySelector("#lib-grid .is-sel") && document.querySelector("#lib-grid .is-sel").dataset.libCase }; });
      if (st.ok) okCheck++; else bad.push(`${id}:页面复核未通过`);
      if (st.card && st.sel === id) okCard++; else bad.push(`${id}:说明卡或选中态不对`);
      await page.keyboard.press("End");
      await sleep(30);
      if (await H.render()) okRender++; else bad.push(`${id}:3D 与 cubing.js 不一致`);
      const f = await H.finalState();
      const goal = set === "F2L" ? f.f2l : set === "OLL" ? f.oll : set === "PLL" ? f.solved : set === "CMLL" ? f.cmll : set === "LSE" ? f.solved : true;
      if (goal) okGoal++; else bad.push(`${id}:终点没达成目标`);
    }
    expect(bad.length === 0, `${name} ${set}：逐个打开 ${opened} 个情况——页面 cubing.js 复核 ${okCheck}、说明卡同步 ${okCard}、末尾 3D 一致 ${okRender}、终点达成目标 ${okGoal}${bad.length ? "；问题：" + bad.slice(0, 6).join("，") : ""}`);
  }
  // 分组筛选：OLL 每个分组的情况数与分组按钮上的数字一致
  await H.act('#lib-methods [data-lib-method="cfop"]');
  await H.act('#lib-sets [data-lib-set="OLL"]');
  const groups = await H.ev(() => Array.from(document.querySelectorAll("#lib-groups [data-lib-group]"), (b) => [b.dataset.libGroup, Number(b.querySelector("small").textContent)]));
  let gOk = true, gSum = 0;
  for (const [g, n] of groups) {
    await H.act(`#lib-groups [data-lib-group="${g}"]`);
    await sleep(80);
    const shown = await H.ev(() => document.querySelectorAll("#lib-grid [data-lib-case]").length);
    if (shown !== n) gOk = false;
    if (g !== "all") gSum += n;
  }
  expect(gOk && gSum === 57 && groups.length > 10, `${name} OLL 分组筛选：${groups.length - 1} 个分组，每组显示数与标注一致，合计 ${gSum}`);
  await H.act('#lib-groups [data-lib-group="Fish Shapes"]');
  await sleep(200);
  const fishIds = await H.ev(() => Array.from(document.querySelectorAll("#lib-grid [data-lib-case]"), (b) => b.dataset.libCase));
  await H.act(`#lib-grid [data-lib-case="${fishIds[1]}"]`);
  await sleep(300);
  await H.shot("lib-02-oll-fish");
  // 动画播放抽样：F2L 13、PLL T、CMLL 的一个、LSE 三小步（阶段末暂停）
  await H.act('#lib-sets [data-lib-set="F2L"]');
  await H.act('#lib-grid [data-lib-case="F2L 13"]');
  await page.waitForFunction(() => window.__cube.app.prog.id === "lib:F2L:F2L 13");
  await H.act("#btn-play", { reveal: false }); await sleep(200); await H.idle();
  const p13 = await H.ev(() => ({ pos: window.__cube.app.pos, n: window.__cube.app.flat.length, stage: document.querySelector("#hud-stage").textContent }));
  expect(p13.pos === p13.n && (await H.render()) && (await H.finalState()).f2l && p13.stage.includes("F2L 13"), `${name} F2L 13 实际播放到底：3D 一致、前两层完成，HUD 显示“${p13.stage}”`);
  await H.shot("lib-03-f2l13-played");
  await H.act('#lib-sets [data-lib-set="PLL"]');
  await H.act('#lib-grid [data-lib-case="T"]');
  await page.waitForFunction(() => window.__cube.app.prog.id === "lib:PLL:T");
  await H.act("#btn-play", { reveal: false }); await sleep(1200); await H.act("#btn-play", { reveal: false }); await H.idle();
  expect(await H.render(), `${name} PLL T 播放中途暂停：3D 一致`);
  await H.act("#btn-play", { reveal: false }); await sleep(200); await H.idle();
  expect((await H.render()) && (await H.finalState()).solved, `${name} PLL T 继续播放到底：整体还原`);
  await H.act('#lib-methods [data-lib-method="roux"]');
  await H.act('#lib-sets [data-lib-set="LSE"]');
  await H.act('#lib-grid [data-lib-case="lse-4"]');
  await page.waitForFunction(() => window.__cube.app.prog.id === "lib:LSE:lse-4");
  const stops = [];
  for (let i = 0; i < 3; i++) { await H.act("#btn-play", { reveal: false }); await sleep(200); await H.idle(); stops.push(await H.ev(() => window.__cube.app.pos)); }
  const lseB = await H.ev(() => window.__cube.app.stageBounds.map((b) => b.end));
  expect(JSON.stringify(stops) === JSON.stringify(lseB) && (await H.render()) && (await H.finalState()).solved, `${name} LSE 例子：三小步各自停在段末 ${JSON.stringify(stops)}，最后还原`);
  await H.ev(() => { document.querySelector('#lib-card [data-seek]') && document.querySelector('#lib-card [data-seek]').click(); });
  await sleep(500);
  await H.shot("lib-04-lse");
  await H.act('#lib-sets [data-lib-set="CMLL"]');
  await H.act('#lib-groups [data-lib-group="Pi"]');
  const piIds = await H.ev(() => Array.from(document.querySelectorAll("#lib-grid [data-lib-case]"), (b) => b.dataset.libCase));
  await H.act(`#lib-grid [data-lib-case="${piIds[2]}"]`);
  await H.act("#btn-play", { reveal: false }); await sleep(200); await H.idle();
  expect((await H.render()) && (await H.finalState()).cmll, `${name} CMLL ${piIds[2]} 播放到底：两侧块保持、顶层四角对好`);
  await H.shot("lib-05-cmll");
  await H.act('#lib-methods [data-lib-method="lbl"]');
  await H.act('#lib-grid [data-lib-case="corner-3"]');
  await page.waitForFunction(() => window.__cube.app.prog.id === "lib:LBL:corner-3");
  await H.act("#btn-next-stage", { reveal: false }); await sleep(300);
  await H.shot("lib-06-lbl");
  if (!mobile) {
    // 桌面：说明卡吸顶。把面板翻到底再点最后一个情况，说明卡要更新且在可见区内
    await H.act('#lib-methods [data-lib-method="cfop"]');
    await H.act('#lib-sets [data-lib-set="F2L"]');
    await H.ev(() => { const p = document.querySelector("#panel"); p.scrollTop = p.scrollHeight; });
    await sleep(200);
    await H.act('#lib-grid [data-lib-case="F2L 41"]', { reveal: false });
    await sleep(200);
    const vis = await H.ev(() => { const c = document.querySelector("#lib-card").getBoundingClientRect(), p = document.querySelector("#panel").getBoundingClientRect(); return { top: c.top - p.top, h: c.height, id: document.querySelector("#lib-card .lc-id").textContent, pad: document.querySelector("#panel").style.scrollPaddingTop }; });
    expect(vis.top >= 0 && vis.top <= 40 && vis.id.includes("F2L 41") && parseFloat(vis.pad) > vis.h, `${name} 面板翻到底点 F2L 41：吸顶说明卡停在面板顶部 ${Math.round(vis.top)}px 处并显示 F2L 41（高 ${Math.round(vis.h)}px，滚动留白 ${vis.pad}）`);
    await H.shot("lib-07-sticky-card");
  } else {
    const ov = await H.ev(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(ov <= 0, `${name} 公式库：页面没有横向溢出（${ov}px）`);
  }
}

// ======================= 十字训练 =======================
async function trainerFlow(page, mobile, name) {
  const H = harness(page, mobile, name);
  await page.evaluate(() => window.scrollTo(0, 0));
  await H.act('.modes [data-mode="trainer"]', { reveal: false });
  await page.waitForFunction(() => window.__cube.app.tr && window.__cube.app.tr.cross.cur && window.__cube.app.prog && window.__cube.app.prog.kind === "trainer", { timeout: 90000 });
  await sleep(300);
  // ---- 规划十字：1 步 ----
  await H.act('[data-tr="level"][data-level="l1"]');
  await sleep(200);
  let cur = await H.ev(() => { const c = window.__cube.app.tr.cross.cur; return { d: c.d, n: c.n, opt: window.__cube.app.tr.T.optimal(c.st).primary }; });
  expect(cur.d === 1 && cur.opt.length === 1, `${name} 十字 1 步题：距离 ${cur.d}`);
  await H.shot("tr-01-cross-l1");
  // 按钮输入 + 退格 + 清空
  await H.act('[data-tr="key"][data-key="R"]'); await H.act('[data-tr="key"][data-key="U\'"]'); await H.act('[data-tr="key"][data-key="F2"]');
  const v1 = await H.ev(() => document.querySelector("#tr-input").value);
  await H.act('[data-tr="back"]');
  const v2 = await H.ev(() => document.querySelector("#tr-input").value);
  await H.act('[data-tr="clear"]');
  const v3 = await H.ev(() => document.querySelector("#tr-input").value);
  expect(v1 === "R U' F2" && v2 === "R U'" && v3 === "", `${name} 转动按钮输入“${v1}”→ 退格“${v2}”→ 清空“${v3}”`);
  await H.act('[data-tr="cross-check"]');
  expect(((await H.text("#tr-body .hint")) || "").includes("先写下"), `${name} 空方案检查：提示先写方案`);
  await H.setInput("R U M'");
  await page.keyboard.press("Enter");
  await sleep(150);
  expect(((await H.text("#tr-body .hint")) || "").includes("只接受"), `${name} 非法记号（M'）被拒绝，回车即检查`);
  // 最少步 + 抵消的两步：判为完成、按合并后步数计
  await H.setInput(`${cur.opt.join(" ")} D D'`);
  await H.act('[data-tr="cross-check"]');
  let res = (await H.text("#tr-body .verify-row")) || "";
  expect(res.includes("✓ 十字完成") && res.includes("正好是最少步数") && res.includes("合并后 1 步") && res.includes("复算一致"), `${name} 最少步 + “D D'”：${res}`);
  // ---- 2–4 步 ----
  await H.act('[data-tr="level"][data-level="l24"]');
  await sleep(200);
  cur = await H.ev(() => { const c = window.__cube.app.tr.cross.cur; return { d: c.d, opt: window.__cube.app.tr.T.optimal(c.st).primary, mob: window.matchMedia("(max-width: 860px)").matches }; });
  expect(cur.d >= 2 && cur.d <= 4 && cur.opt.length === cur.d, `${name} 十字 2–4 步题：距离 ${cur.d}`);
  // 任意有效方案：最少步 + (R U R' U')×6（整体不变）——必须判为完成，并按实际步数算多用了几步
  await H.setInput(`${cur.opt.join(" ")} (R U R' U')6`);
  if (mobile) expect(await H.ev(() => document.body.classList.contains("is-typing") && getComputedStyle(document.querySelector(".player")).position === "relative"), `${name} 手机：输入框获得焦点时 3D 区不再吸顶（让出位置给输入框和软键盘）`);
  await H.act('[data-tr="cross-check"]');
  res = (await H.text("#tr-body .verify-row")) || "";
  if (mobile) expect(await H.ev(() => { const el = document.querySelector("#tr-body .verify-row"); if (!el) return false; const r = el.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + 20, r.top + 12); return r.top >= 0 && r.bottom <= window.innerHeight && !!hit && el.contains(hit); }), `${name} 手机：输入时点“检查”，结果出现在可见处、没被 3D 区挡住`);
  const mm = res.match(/你的方案 (\d+) 步.*最少 (\d+) 步，多用 (\d+) 步/);
  expect(res.includes("✓ 十字完成") && mm && Number(mm[1]) - Number(mm[2]) === Number(mm[3]) && Number(mm[2]) === cur.d && Number(mm[1]) >= 24, `${name} 有效但更长的方案判为完成：${res}`);
  // 未完成：少最后一步
  await H.setInput(cur.opt.slice(0, -1).join(" ") || "U");
  await H.act('[data-tr="cross-check"]');
  res = (await H.text("#tr-body .verify-row")) || "";
  const edgesBad = await H.ev(() => document.querySelectorAll("#tr-body .tr-edges .bad").length);
  expect(res.includes("✗ 十字还没完成") && edgesBad >= 1 && res.includes(`最少 ${cur.d} 步`), `${name} 少做一步：判为未完成，${edgesBad} 条白棱标出问题`);
  await H.shot("tr-02-cross-wrong");
  await H.act('[data-tr="cross-play-mine"]'); await sleep(200); await H.idle();
  expect((await H.render()) && !(await H.finalState()).cross, `${name} 播放“你的方案”：3D 一致，十字确实没完成`);
  if (mobile) expect(await page.waitForFunction(() => !document.body.classList.contains("is-typing") && getComputedStyle(document.querySelector(".player")).position === "sticky" && Math.abs(document.querySelector(".player").getBoundingClientRect().top) < 2, { timeout: 8000 }).then(() => true, () => false), `${name} 手机：点播放时 3D 区滚回视野并恢复吸顶`);
  await H.act('[data-tr="cross-reveal"]');
  await sleep(150);
  const rv = await H.ev(() => ({ head: document.querySelector(".tr-reveal-head b").textContent, sols: document.querySelectorAll('[data-tr="cross-play"]').length }));
  expect(rv.head === `最少 ${cur.d} 步` && rv.sols >= 1, `${name} 揭晓：“${rv.head}”，列出 ${rv.sols} 条最短解`);
  await H.act('[data-tr="cross-play"][data-k="0"]'); await sleep(200); await H.idle();
  const fs = await H.finalState();
  expect((await H.render()) && fs.cross && (await H.ev(() => window.__cube.app.flat.length)) === cur.d, `${name} 播放最少步十字：3D 一致，十字完成，${cur.d} 步`);
  await H.shot("tr-03-cross-revealed");
  // 只看白棱
  await H.act('[data-tr-opt="onlyCross"]');
  await sleep(150);
  expect(await H.ev(() => window.__cube.app.prog.show && window.__cube.app.prog.show.size === 10 && window.__cube.app.prog.show.has("E4")), `${name} 勾选“只看白棱”：只给四条白棱和中心着色`);
  await H.act('[data-tr-opt="onlyCross"]');
  // ---- 随机打乱 ----
  await H.act('[data-tr="level"][data-level="rand"]');
  await page.waitForFunction(() => { const c = window.__cube.app.tr.cross; return !c.loading && c.cur && c.cur.label.includes("随机"); }, { timeout: 90000 });
  await H.act('[data-tr="cross-reveal"]');
  const rd = await H.ev(() => { const c = window.__cube.app.tr.cross.cur; return { d: c.d, label: c.label, head: document.querySelector(".tr-reveal-head b").textContent, ok: c.opt.sols.every((s) => s.ok) }; });
  expect(rd.head === `最少 ${rd.d} 步` && rd.d >= 1 && rd.d <= 8 && rd.ok, `${name} 随机状态打乱（${rd.label}）：最少 ${rd.d} 步，最短解都经 cubing.js 复算`);
  // ---- 15 秒倒计时 ----
  await H.act('[data-tr-opt="timer"]');
  await H.act('[data-tr="cross-new"]');
  await page.waitForFunction(() => { const c = window.__cube.app.tr.cross; return !c.loading && c.cur && c.cur.timeLeft != null; }, { timeout: 90000 });
  const t0 = await H.ev(() => window.__cube.app.tr.cross.cur.timeLeft);
  await sleep(5200);
  await H.shot("tr-04-cross-timer");
  await page.waitForFunction(() => window.__cube.app.prog && window.__cube.app.prog.cover === true, { timeout: 20000 });
  expect(t0 >= 13 && t0 <= 15 && (await H.text("#tr-timer")).includes("观察时间到"), `${name} 15 秒倒计时：到时魔方遮住，提示凭记忆作答`);
  await H.shot("tr-05-cross-covered");
  await H.act('[data-tr="uncover"]');
  expect(await H.ev(() => window.__cube.app.prog.cover === false), `${name} 点“显示魔方”取消遮盖`);
  await H.act('[data-tr-opt="timer"]');
  await H.act('[data-tr="level"][data-level="l24"]');
  const st = await H.text("#tr-body .tr-stats");
  expect(/已答 \d+ 题/.test(st), `${name} 本页练习统计：${st}`);

  // ---- 跟踪一组 ----
  await H.act('#tr-tabs [data-tr-tab="pair"]');
  await page.waitForFunction(() => { const p = window.__cube.app.tr.pair; return p.cur && !p.loading; }, { timeout: 120000 });
  await sleep(300);
  await H.shot("tr-06-pair-question");
  let q = await H.ev(() => { const c = window.__cube.app.tr.pair.cur; const qq = c.qs[c.slot]; return { slot: c.slot, wrong: qq.options.findIndex((o) => !o.correct), right: qq.answer, n: qq.options.length }; });
  expect(q.n === 4, `${name} 跟踪一组：4 个选项（${q.slot}）`);
  await H.act(`[data-tr="pair-pick"][data-i="${q.wrong}"]`);
  res = (await H.text("#tr-body .verify-row")) || "";
  const dis = await H.ev(() => Array.from(document.querySelectorAll('[data-tr="pair-pick"]')).every((b) => b.disabled));
  expect(res.includes("✗ 不对") && res.includes(`正确答案是 ${"ABCD"[q.right]}`) && dis, `${name} 选错：${res.slice(0, 60)}…`);
  await H.shot("tr-07-pair-answered");
  await H.act('[data-tr="pair-play"]'); await sleep(200); await H.idle();
  expect(await H.render(), `${name} 播放十字验证这一组的位置：3D 一致`);
  const follow = await H.ev(() => !!window.__cube.app.tr.pair.cur.follow);
  if (follow) {
    await H.act('[data-tr="pair-follow"]');
    await sleep(150); await H.idle();
    for (let i = 0; i < 8 && (await H.ev(() => window.__cube.app.pos < window.__cube.app.flat.length)); i++) { await H.act("#btn-play", { reveal: false }); await sleep(150); await H.idle(); }
    const f = await H.finalState();
    expect((await H.render()) && f.cross && f.slots.includes(q.slot), `${name} 接着做这一组：十字保持，${q.slot} 归位`);
    await H.shot("tr-08-pair-follow");
  } else note(`  （本题这一组十字后已归位，没有“接着做”）`);
  // 换一题、答对
  await H.act('[data-tr="pair-new"]');
  await page.waitForFunction(() => { const p = window.__cube.app.tr.pair; return p.cur && !p.loading && p.cur.answer == null; }, { timeout: 120000 });
  q = await H.ev(() => { const c = window.__cube.app.tr.pair.cur; return { slot: c.slot, right: c.qs[c.slot].answer, other: ["FR", "FL", "BR", "BL"].find((k) => k !== c.slot && c.qs[k]) }; });
  if (q.other) {
    await H.act(`[data-tr="pair-slot"][data-slot="${q.other}"]`);
    const sw = await H.ev(() => window.__cube.app.tr.pair.cur.slot);
    expect(sw === q.other, `${name} 换跟踪的组：${q.slot} → ${sw}`);
    q.right = await H.ev(() => { const c = window.__cube.app.tr.pair.cur; return c.qs[c.slot].answer; });
  }
  await H.act(`[data-tr="pair-pick"][data-i="${q.right}"]`);
  res = (await H.text("#tr-body .verify-row")) || "";
  expect(res.includes("✓ 预判正确"), `${name} 选对：${res.slice(0, 40)}…`);
  const caseId = await H.ev(() => window.__cube.app.tr.pair.cur.caseId);
  if (caseId) {
    await H.act("[data-lib-goto]");
    await page.waitForFunction((id) => window.__cube.app.mode === "library" && window.__cube.app.prog && window.__cube.app.prog.id === `lib:F2L:${id}`, { timeout: 30000 }, caseId);
    expect(true, `${name} “在公式库中查看”跳到 ${caseId}`);
    await page.evaluate(() => window.scrollTo(0, 0));
    await H.act('.modes [data-mode="trainer"]', { reveal: false });
    await page.waitForFunction(() => window.__cube.app.mode === "trainer" && window.__cube.app.tr.tab === "pair");
    expect(await H.ev(() => window.__cube.app.tr.pair.cur.answer != null), `${name} 回到十字训练：刚才的题目和作答还在`);
  }

  // ---- 扩展十字 ----
  await H.act('#tr-tabs [data-tr-tab="xcross"]');
  await page.waitForFunction(() => window.__cube.app.tr.xc.cur && window.__cube.app.tr.tab === "xcross");
  for (const type of ["X", "XX", "XXX"]) {
    await H.act(`[data-tr="x-type"][data-type="${type}"]`);
    await sleep(200);
    const it = await H.ev(() => { const c = window.__cube.app.tr.xc.cur; return { type: c.item.type, slots: c.item.slots, best: c.item.best, k: c.item.k, route: c.item.routes[0], con: c.item.construct, cross: c.item.crossFirst.cross, n: c.item.n }; });
    expect(it.type === type && it.slots.length === it.n, `${name} ${type}Cross 题：${it.k} 步内最多带 ${it.n} 组（答案 ${it.slots.join("+")}，最少 ${it.best} 步）`);
    // 选错：故意少选一组（XCross 时选一个不对的组）
    const wrongPick = it.n > 1 ? it.slots.slice(0, -1) : [["FR", "FL", "BR", "BL"].find((k) => k !== it.slots[0])];
    for (const k of wrongPick) await H.act(`[data-tr="x-slot"][data-slot="${k}"]`);
    await H.act('[data-tr="x-check"]');
    res = (await H.text("#tr-body .verify-row")) || "";
    expect(res.includes("✗ 不对") && res.includes(`最少 ${it.best} 步`), `${name} ${type}：选错判为不对`);
    for (const k of wrongPick) await H.act(`[data-tr="x-slot"][data-slot="${k}"]`); // 取消
    for (const k of it.slots) await H.act(`[data-tr="x-slot"][data-slot="${k}"]`);
    await H.act('[data-tr="x-check"]');
    res = (await H.text("#tr-body .verify-row")) || "";
    const feas = await H.ev(() => document.querySelectorAll("#tr-body .tr-feas li").length);
    expect(res.includes("✓ 找对了") && feas >= 2, `${name} ${type}：选对判为找对，列出 ${feas - 1} 种可行组合及最少步数`);
    if (type === "XX") await H.shot("tr-09-x-checked");
    // 方案判定：最少步路线、构造路线、只做十字、非法输入
    await H.setInput(it.route);
    await H.act('[data-tr="x-sol"]');
    const r1 = await H.ev(() => { const r = window.__cube.app.tr.xc.cur.res; return r && { cross: r.cross, slots: r.slots, moves: r.moves, kp: r.kp }; });
    const msg1 = await H.ev(() => Array.from(document.querySelectorAll("#tr-body .verify-row")).pop().textContent);
    expect(r1 && r1.cross && it.slots.every((k) => r1.slots.includes(k)) && r1.moves === it.best && r1.kp && msg1.includes("你找到了最少步"), `${name} ${type}：输入最少步路线 → ${msg1.replace(/\s+/g, " ").slice(0, 70)}`);
    await H.setInput(it.con);
    await page.keyboard.press("Enter");
    await sleep(100);
    const r2 = await H.ev(() => { const r = window.__cube.app.tr.xc.cur.res; return r && { cross: r.cross, slots: r.slots, moves: r.moves, kp: r.kp }; });
    expect(r2 && r2.cross && it.slots.every((k) => r2.slots.includes(k)) && r2.moves === it.k && r2.kp, `${name} ${type}：输入构造路线（${it.k} 步）判为有效`);
    await H.setInput(it.cross);
    await H.act('[data-tr="x-sol"]');
    const msg3 = await H.ev(() => Array.from(document.querySelectorAll("#tr-body .verify-row")).pop().textContent);
    expect(msg3.includes("✗ 还不够"), `${name} ${type}：只做最少步十字 → ${msg3.replace(/\s+/g, " ").slice(0, 50)}`);
    await H.act('[data-tr="x-play-mine"]'); await sleep(200); await H.idle();
    expect((await H.render()) && (await H.finalState()).cross, `${name} ${type}：播放“你的方案”（只做十字）3D 一致，十字完成`);
    await H.act('[data-tr="x-reveal"]');
    await sleep(150);
    const heads = await H.ev(() => Array.from(document.querySelectorAll("#tr-body .tr-reveal-head b"), (b) => b.textContent));
    expect(heads.length === 3 && heads[0].startsWith(`全局最少 ${it.best} 步`) && heads[1].startsWith(`出题用的构造路线：${it.k} 步`) && heads[2].startsWith("对照：先十字"), `${name} ${type}：揭晓分三层——${heads.join(" / ")}`);
    for (const [sel, label] of [['[data-tr="x-play"][data-k="0"]', "最少步路线"], ['[data-tr="x-play-con"]', "构造路线"], ['[data-tr="x-play-cf"]', "先十字再插入"]]) {
      await H.act(sel);
      for (let i = 0; i < 6 && (await H.ev(() => window.__cube.app.pos < window.__cube.app.flat.length)); i++) { if (i) await H.act("#btn-play", { reveal: false }); await sleep(150); await H.idle(); }
      const f = await H.finalState();
      const n = await H.ev(() => window.__cube.app.flat.length);
      expect((await H.render()) && f.cross && it.slots.every((k) => f.slots.includes(k)), `${name} ${type}：播放${label}（${n} 步）到底，3D 一致，十字 + ${it.slots.join("+")} 完成`);
    }
    if (type === "XX") await H.shot("tr-10-x-revealed");
  }
  if (mobile) {
    const ov = await H.ev(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(ov <= 0, `${name} 十字训练：页面没有横向溢出（${ov}px）`);
  }
}

for (const [name, vp, mobile] of [
  ["desktop", { width: 1440, height: 900, deviceScaleFactor: 1 }, false],
  ["mobile", { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, true],
]) {
  if (ONLY !== "all" && ONLY !== name) continue;
  const t0 = Date.now();
  const { page, errors, warnings } = await openPage(vp, name);
  try {
    await libraryFlow(page, mobile, name);
    await trainerFlow(page, mobile, name);
  } catch (e) {
    expect(false, `${name} 流程中断：${String((e && e.stack) || e).split("\n").slice(0, 4).join(" | ")}`);
    try { await page.screenshot({ path: `${OUT}/${name}-ERROR.png` }); } catch {}
  }
  expect(errors.length === 0, `${name} 控制台零报错${errors.length ? "：" + errors.slice(0, 4).join(" | ") : ""}`);
  if (warnings.length) note(`  ${name} 控制台警告 ${warnings.length} 条：${warnings.slice(0, 3).join(" | ")}`);
  note(`  ${name} 用时 ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  await page.close();
}
await browser.close();
writeFileSync(`${OUT}/e2e-new-log.txt`, log.join("\n") + `\n\n失败项：${fail.length}\n${fail.join("\n")}\n`);
console.log(`\n失败项：${fail.length}`);
process.exit(fail.length ? 1 : 0);
