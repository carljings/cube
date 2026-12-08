// 上线核对（只读，不改任何东西）：按逐文件 SHA-256 清单从站点逐个下载并比对内容，
// 同时核对每个响应的状态码、内容类型、缓存策略与安全响应头（CSP 等）与旧版线上完全相同。
// 用法：node tools/verify-deploy.mjs <站点根 URL，如 https://carljings.top/cube/> <SHA256SUMS-dist.txt> [结果 JSON 路径]
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";

const [base, manifestPath, outPath] = process.argv.slice(2);
if (!base || !manifestPath || !base.endsWith("/")) { console.error("用法：node tools/verify-deploy.mjs <以 / 结尾的站点根 URL> <SHA256SUMS-dist.txt> [结果 JSON]"); process.exit(2); }
// 2026-10-27 只读抓取的旧版线上响应头（work/live-baseline/headers-*.txt）；新版不改 nginx，所以必须一字不差
const SECURITY = {
  "content-security-policy": "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "strict-origin-when-cross-origin",
  "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
};
const TYPE = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css", ".json": "application/json", ".txt": "text/plain", ".woff2": "font/woff2", ".woff": "font/woff" };
const sha = (buf) => createHash("sha256").update(buf).digest("hex");
const entries = readFileSync(manifestPath, "utf8").trim().split("\n").map((l) => { const m = l.match(/^([0-9a-f]{64}) [ *](.+)$/); if (!m) throw new Error(`清单格式不对：${l}`); return { sha: m[1], rel: m[2].replace(/^\.\//, "") }; });
const problems = [];
const results = [];
async function get(url, opts = {}) {
  const res = await fetch(url, { redirect: "manual", headers: { "Cache-Control": "no-cache", Pragma: "no-cache" }, ...opts });
  const buf = Buffer.from(await res.arrayBuffer());
  return { res, buf };
}
function checkHeaders(rel, res) {
  const out = [];
  for (const [k, v] of Object.entries(SECURITY)) if (res.headers.get(k) !== v) out.push(`${k} = ${JSON.stringify(res.headers.get(k))}`);
  const cc = res.headers.get("cache-control");
  const wantCC = rel.startsWith("assets/") ? "public, max-age=31536000, immutable" : "no-cache";
  if (cc !== wantCC) out.push(`cache-control = ${JSON.stringify(cc)}（应为 ${wantCC}）`);
  const ext = rel.slice(rel.lastIndexOf("."));
  const ct = res.headers.get("content-type") || "";
  if (TYPE[ext] && !ct.startsWith(TYPE[ext])) out.push(`content-type = ${JSON.stringify(ct)}（应以 ${TYPE[ext]} 开头）`);
  return out;
}
let i = 0;
const queue = entries.slice();
async function worker() {
  while (queue.length) {
    const e = queue.shift();
    const url = new URL(e.rel, base).href;
    try {
      const { res, buf } = await get(url);
      const got = sha(buf);
      const hp = checkHeaders(e.rel, res);
      const ok = res.status === 200 && got === e.sha && hp.length === 0;
      results.push({ rel: e.rel, status: res.status, bytes: buf.length, sha256: got, ok, headerProblems: hp });
      if (!ok) problems.push(`${e.rel}：HTTP ${res.status}${got !== e.sha ? `，SHA-256 ${got} ≠ 清单 ${e.sha}` : ""}${hp.length ? "，" + hp.join("；") : ""}`);
    } catch (err) { problems.push(`${e.rel}：请求失败 ${err.message}`); }
    if (++i % 20 === 0) console.log(`  已核对 ${i}/${entries.length}`);
  }
}
await Promise.all(Array.from({ length: 6 }, worker));
// 目录地址本身返回的就是清单里的 index.html；不带斜杠的地址 301 到带斜杠的地址
const idx = entries.find((e) => e.rel === "index.html");
{
  const { res, buf } = await get(base);
  const hp = checkHeaders("index.html", res);
  const ok = res.status === 200 && idx && sha(buf) === idx.sha && hp.length === 0;
  results.push({ rel: "(目录地址)", status: res.status, sha256: sha(buf), ok, headerProblems: hp });
  if (!ok) problems.push(`目录地址 ${base}：HTTP ${res.status}，SHA-256 ${sha(buf)}${idx ? `（清单 index.html ${idx.sha}）` : ""}${hp.length ? "，" + hp.join("；") : ""}`);
}
{
  const noSlash = base.replace(/\/$/, "");
  const { res } = await get(noSlash);
  const loc = res.headers.get("location") || "";
  const ok = [301, 308].includes(res.status) && new URL(loc, noSlash).href === base;
  results.push({ rel: "(不带斜杠)", status: res.status, location: loc, ok });
  if (!ok) problems.push(`${noSlash}：HTTP ${res.status}，Location ${JSON.stringify(loc)}（应 301 到 ${base}）`);
}
const summary = { checkedAt: new Date().toISOString(), base, manifest: manifestPath, manifestSha256: sha(readFileSync(manifestPath)), files: entries.length, ok: results.filter((r) => r.ok).length, problems };
if (outPath) writeFileSync(outPath, JSON.stringify({ ...summary, results }, null, 1));
console.log(JSON.stringify(summary, null, 1));
process.exit(problems.length ? 1 : 0);
