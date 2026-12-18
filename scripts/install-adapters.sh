#!/usr/bin/env bash
# 同步 Taobao OpenCLI 适配器到 ~/.opencli/clis/taobao
# 确保源码真理库 (clis/taobao) 与运行态适配器保持字节级一致

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$HERE/.." && pwd)"
SRC="${TAOBAO_ADAPTER_SRC:-$PROJECT_ROOT/clis/taobao}"
DEST="${TAOBAO_ADAPTER_DEST:-$HOME/.opencli/clis/taobao}"

if [ ! -d "$SRC" ]; then
  echo "错误: 未找到适配器源码目录: $SRC" >&2
  exit 2
fi

# Expanding an unfiltered glob also ships drafts. A narrow update must leave
# unrelated runtime adapters untouched. Validate the whole selection first.
files=()
if (( $# )); then
  for name in "$@"; do
    if [[ ! "$name" =~ ^[a-zA-Z0-9_-]+\.js$ || ! -f "$SRC/$name" ]]; then
      echo "无效的适配器文件名 $name" >&2
      exit 2
    fi
    files+=("$SRC/$name")
  done
else
  for f in "$SRC"/*.js; do
    [[ -f "$f" && "${f##*/}" =~ ^[a-zA-Z0-9_-]+\.js$ ]] || continue
    files+=("$f")
  done
fi
if (( ! ${#files[@]} )); then
  echo "未找到可安装的适配器" >&2
  exit 2
fi
if [[ -L "$DEST" ]]; then
  echo "目标目录不能是符号链接" >&2
  exit 2
fi
for f in "${files[@]}"; do
  target="$DEST/${f##*/}"
  if [[ -L "$f" || -L "$target" || -d "$target" ]]; then
    echo "源和目标必须是普通文件" >&2
    exit 2
  fi
  node --check "$f"
done
mkdir -p "$DEST"
for f in "${files[@]}"; do
  target="$DEST/${f##*/}"
  if ! cmp -s "$f" "$target"; then
    cp -p "$f" "$target"
  fi
  cmp "$f" "$target"
done

echo "已复核 ${#files[@]} 个适配器 -> $DEST"

if [[ "${TAOBAO_SKIP_DAEMON_RESTART:-0}" = 1 ]]; then
  echo "浏览器桥保持运行，未检查注册表"
elif command -v opencli >/dev/null 2>&1; then
  opencli daemon restart >/dev/null
  # Verify the chosen commands, not a single unrelated adapter already present.
  opencli list --site taobao -f json | node -e '
    const { readFileSync } = require("node:fs");
    const { basename } = require("node:path");
    const raw = JSON.parse(readFileSync(0, "utf8"));
    const data = raw.data || raw;
    const rows = Array.isArray(data) ? data : data.commands;
    const names = new Set(rows?.map(row => row.command));
    for (const file of process.argv.slice(1)) {
      const name = "taobao " + basename(file, ".js");
      if (!names.has(name)) {
        console.error("命令未注册", name);
        process.exitCode = 1;
      }
    }
  ' "${files[@]}"
  echo "已确认所选命令在本机注册"
fi
