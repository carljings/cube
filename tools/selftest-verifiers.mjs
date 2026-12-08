// 验算工具的自测：把公式库 / 训练题库故意改坏一处，验算工具必须报出失败（退出码非 0、failures 非空）；
// 未改动的原始数据必须零失败。改坏的副本与报告只写到 work/mutants/，不碰正式数据和正式报告。
// 用法（在 site/ 下）：node tools/selftest-verifiers.mjs
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { spawnSync } from "node:child_process";

const dir = new URL("../../work/mutants/", import.meta.url).pathname;
mkdirSync(dir, { recursive: true });
const lib = JSON.parse(readFileSync(new URL("../src/data/library.json", import.meta.url), "utf8"));
const bank = JSON.parse(readFileSync(new URL("../src/data/trainer.json", import.meta.url), "utf8"));
const inv = (m) => (m.endsWith("'") ? m.slice(0, -1) : m.endsWith("2") ? m : m + "'");
const mutants = [];
const mut = (kind, name, base, f) => { const x = JSON.parse(JSON.stringify(base)); f(x); const file = `${dir}${kind}-${name}.json`; writeFileSync(file, JSON.stringify(x)); mutants.push({ kind, name, file }); };

mut("lib", "f2l-alg", lib, (x) => { x.F2L[0].alg = "U R U R'"; x.F2L[0].names = ["U", "R", "U", "R'"]; });
mut("lib", "oll-swap-id", lib, (x) => { const a = x.OLL[4].id; x.OLL[4].id = x.OLL[5].id; x.OLL[5].id = a; });
mut("lib", "cmll-setup", lib, (x) => { x.CMLL[3].setup = x.CMLL[3].setup.concat(["F"]); });
mut("lib", "pll-netrot", lib, (x) => { x.PLL.find((c) => c.id === "E").netRot = ""; });
mut("lib", "lse-stage", lib, (x) => { x.LSE[1].stages[1].moves = x.LSE[1].stages[1].moves.slice(0, -1); });
mut("lib", "lbl-alg", lib, (x) => { x.LBL[3].moves = x.LBL[3].moves.slice(0, -1); });
mut("lib", "f2l-drop-case", lib, (x) => { x.F2L.splice(7, 1); });
mut("bank", "route-last-move", bank, (x) => { const r = x.xcross[0].routes[0].split(" "); r[r.length - 1] = inv(r[r.length - 1]) === r[r.length - 1] ? r[r.length - 1][0] : inv(r[r.length - 1]); x.xcross[0].routes[0] = r.join(" "); });
mut("bank", "L-off-by-one", bank, (x) => { const q = x.xcross.find((t) => t.type === "XX"); const k = Object.keys(q.L).find((t) => q.L[t] != null && t.split("+").length === 1); q.L[k] += 1; });
mut("bank", "construct-short", bank, (x) => { x.xcross[2].construct = x.xcross[2].construct.split(" ").slice(0, -1).join(" "); });
mut("bank", "best-minus-one", bank, (x) => { x.xcross[3].best -= 1; });
mut("bank", "cross-distance", bank, (x) => { x.cross.l24[0].d = x.cross.l24[0].d === 4 ? 3 : x.cross.l24[0].d + 1; });
mut("bank", "crossfirst-total", bank, (x) => { x.xcross[4].crossFirst.total += 1; });
mut("bank", "distribution", bank, (x) => { x.crossDistribution["8"] = 101; });

const run = (kind, file) => {
  const env = { ...process.env, REPORT: `${dir}report-${kind}-${file ? file.split("/").pop() : "original.json"}` };
  if (file) env[kind === "lib" ? "LIB" : "BANK"] = file;
  const tool = kind === "lib" ? "tools/verify-library.mjs" : "tools/verify-trainer.mjs";
  const r = spawnSync("node", ["--max-old-space-size=4096", tool, ...(kind === "bank" ? ["300"] : [])], { env, encoding: "utf8", maxBuffer: 64 << 20 });
  const rep = JSON.parse(readFileSync(env.REPORT, "utf8"));
  return { code: r.status, failures: rep.failures.length, first: rep.failures[0] || "" };
};
const rows = [];
let ok = true;
for (const kind of ["lib", "bank"]) {
  const r = run(kind, null);
  const pass = r.code === 0 && r.failures === 0;
  ok &&= pass;
  rows.push({ kind, name: "（原始数据）", expect: "零失败", ...r, pass });
  console.log(`${pass ? "✓" : "✗"} ${kind} 原始数据：退出码 ${r.code}，失败 ${r.failures}`);
}
for (const m of mutants) {
  const r = run(m.kind, m.file);
  const pass = r.code !== 0 && r.failures > 0;
  ok &&= pass;
  rows.push({ kind: m.kind, name: m.name, expect: "报出失败", ...r, pass });
  console.log(`${pass ? "✓" : "✗"} ${m.kind} 改坏「${m.name}」：退出码 ${r.code}，失败 ${r.failures}｜${r.first.slice(0, 90)}`);
}
writeFileSync(new URL("../reports/selftest-verifiers.json", import.meta.url), JSON.stringify({ generatedAt: new Date().toISOString(), ok, rows }, null, 1));
console.log(ok ? "自测通过：原始数据零失败，每个改坏的副本都被报出" : "自测未通过");
process.exit(ok ? 0 : 1);
