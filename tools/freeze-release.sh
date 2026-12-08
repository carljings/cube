#!/usr/bin/env bash
# 冻结发布：构建 dist → 逐文件 SHA-256 清单 → 可复现的 tar 包（固定 mtime / 属主 / 排序）→ 解包核对 →
# 用冻结的源码包在空目录里重新构建一次，确认得到逐字节相同的 dist。
# 用法（在 site/ 下）：bash tools/freeze-release.sh <发布号，如 20261027T0900Z>
set -euo pipefail
TS="${1:?需要发布号，例如 20261027T0900Z}"
[[ "$TS" =~ ^[0-9]{8}T[0-9]{4}Z$ ]] || { echo "发布号格式应为 YYYYMMDDTHHMMZ"; exit 2; }
SITE="$(cd "$(dirname "$0")/.." && pwd)"
ROOT="$(cd "$SITE/.." && pwd)"
OUT="$ROOT/out/release-$TS"
TMP="$ROOT/work/tmp/freeze-$TS"
# 文件时间统一为发布号对应的时刻（nginx 的 ETag = mtime + 大小，新旧版不会撞 ETag）
MTIME="${TS:0:4}-${TS:4:2}-${TS:6:2} ${TS:9:2}:${TS:11:2}:00Z"
[[ -e "$OUT" ]] && { echo "$OUT 已存在，不覆盖"; exit 2; }
mkdir -p "$OUT" "$TMP"

cd "$SITE"
rm -rf dist
npx vite build --outDir dist --emptyOutDir > "$OUT/build.log" 2>&1
manifest() { (cd "$1" && find . -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sed 's#  \./#  #'); }
manifest dist > "$OUT/SHA256SUMS-dist.txt"
tar --sort=name --mtime="$MTIME" --owner=0 --group=0 --numeric-owner --mode='u=rwX,go=rX' -C dist -cf - . | gzip -n -9 > "$OUT/cube-dist-$TS.tgz"

# 源码：页面源码、构建配置、生成与验算工具、验算报告（不含截图）、公式编号参考文件
SRC_LIST="$TMP/src-files.txt"
(
  cd "$ROOT"
  ls site/index.html site/package.json site/package-lock.json site/vite.config.js
  find site/src site/public site/tools site/licenses -type f
  find site/reports -maxdepth 1 -type f \( -name '*.json' -o -name '*.log' \)
  echo out/trainer-20261022/reference-cases.json
) | LC_ALL=C sort > "$SRC_LIST"
(cd "$ROOT" && tr '\n' '\0' < "$SRC_LIST" | xargs -0 sha256sum) > "$OUT/SHA256SUMS-src.txt"
tar --sort=name --mtime="$MTIME" --owner=0 --group=0 --numeric-owner --mode='u=rwX,go=rX' -C "$ROOT" -T "$SRC_LIST" -cf - | gzip -n -9 > "$OUT/cube-src-$TS.tgz"

# 核对 1：dist 包解开后逐文件与清单一致，文件数相同
mkdir -p "$TMP/x-dist" && tar -xzf "$OUT/cube-dist-$TS.tgz" -C "$TMP/x-dist"
(cd "$TMP/x-dist" && sha256sum --quiet -c "$OUT/SHA256SUMS-dist.txt")
[[ "$(cd "$TMP/x-dist" && find . -type f | wc -l)" == "$(wc -l < "$OUT/SHA256SUMS-dist.txt")" ]] || { echo "dist 包文件数与清单不符"; exit 1; }
# 核对 2：源码包解开后逐文件一致
mkdir -p "$TMP/x-src" && tar -xzf "$OUT/cube-src-$TS.tgz" -C "$TMP/x-src"
(cd "$TMP/x-src" && sha256sum --quiet -c "$OUT/SHA256SUMS-src.txt")
# 核对 3：用冻结的源码包重新构建（依赖用同一份 node_modules），dist 逐字节相同
ln -s "$SITE/node_modules" "$TMP/x-src/site/node_modules"
(cd "$TMP/x-src/site" && npx vite build --outDir "$TMP/rebuild" --emptyOutDir > "$TMP/rebuild.log" 2>&1)
diff <(manifest "$TMP/rebuild") "$OUT/SHA256SUMS-dist.txt" > "$OUT/rebuild-diff.txt" && echo "从冻结源码重新构建：dist 逐文件 SHA-256 完全一致" | tee "$OUT/rebuild-check.txt" || { echo "从冻结源码重新构建得到的 dist 不同，见 rebuild-diff.txt"; exit 1; }

(cd "$OUT" && sha256sum "cube-dist-$TS.tgz" "cube-src-$TS.tgz" SHA256SUMS-dist.txt SHA256SUMS-src.txt) > "$OUT/SHA256SUMS-bundles.txt"
echo "冻结完成：$OUT"
echo "  dist 文件 $(wc -l < "$OUT/SHA256SUMS-dist.txt") 个；源码文件 $(wc -l < "$OUT/SHA256SUMS-src.txt") 个"
echo "  index.html $(grep '  index.html$' "$OUT/SHA256SUMS-dist.txt" | cut -d' ' -f1)"
cat "$OUT/SHA256SUMS-bundles.txt"
