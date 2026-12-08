// 由验算报告生成页面用的 src/data/stats.json，保证页面数字与可下载的验算记录一致。
// 公式库、十字训练的报告必须对应当前要发布的数据文件（按 SHA-256 核对），且零失败，否则不生成。
// 用法：node tools/make-stats.mjs [随机状态报告] [公式表报告] [公式库报告] [十字训练报告]
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
const p = (x) => new URL(x, new URL("../", import.meta.url));
const sha = (x) => createHash("sha256").update(readFileSync(p(x))).digest("hex");
const rs = JSON.parse(readFileSync(process.argv[2] || p("reports/verify-random-states-1000.json"), "utf8"));
const al = JSON.parse(readFileSync(process.argv[3] || p("reports/algs-report.json"), "utf8"));
const lb = JSON.parse(readFileSync(process.argv[4] || p("reports/verify-library.json"), "utf8"));
const tr = JSON.parse(readFileSync(process.argv[5] || p("reports/verify-trainer.json"), "utf8"));
const failures = Array.isArray(rs.failures) ? rs.failures.length : rs.failures;
if (failures !== 0 || al.oll.uncoveredPatterns.length !== 0 || al.pll.uncoveredStates !== 0) throw new Error("报告里有失败或未覆盖，不生成统计");
if (lb.failures.length !== 0 || lb.librarySha256 !== sha("src/data/library.json")) throw new Error("公式库验算报告有失败，或与当前 library.json 不对应");
if (tr.failures.length !== 0 || tr.trainerSha256 !== sha("src/data/trainer.json") || tr.librarySha256 !== sha("src/data/library.json")) throw new Error("十字训练验算报告有失败，或与当前数据文件不对应");
const perMethod = Object.fromEntries(Object.entries(rs.perMethod).map(([k, v]) => [k, {
  mean: v.totalMoves.mean, p95: v.totalMoves.p95, max: v.totalMoves.max,
  stages: Object.fromEntries(Object.entries(v.stages).map(([id, s]) => [id, s.mean])),
  timeMeanMs: v.timeMs.mean,
}]));
const stats = {
  samples: rs.samples, kind: rs.kind, generatedAt: rs.generatedAt, failures, perMethod,
  ollClasses: al.oll.classesIncludingSolved - 1, pllClasses: al.pll.classesIncludingSolved - 1,
  library: {
    statesChecked: lb.summary.statesChecked, failures: 0,
    perCase: Object.fromEntries(Object.entries(lb.sets).map(([k, v]) => [k, v.statesChecked / v.cases])),
    lbl: Object.fromEntries(lb.lbl.map((x) => [x.id, x.states])),
  },
  trainer: {
    failures: 0, crossPuzzles: tr.cross.l1.puzzles + tr.cross.l24.puzzles, randomStates: tr.random.states, gradeCases: tr.grade.cases,
    xcrossPuzzles: tr.xcross.puzzles, xcrossSubsets: tr.xcross.subsetsChecked, xcrossRoutes: tr.xcross.routes, pairQuestions: tr.pair.questions,
  },
};
for (const [k, v] of Object.entries(stats.library.perCase)) if (!Number.isInteger(v)) throw new Error(`公式库 ${k} 每个情况的状态数不是整数`);
writeFileSync(p("src/data/stats.json"), JSON.stringify(stats));
console.log(JSON.stringify(stats));
