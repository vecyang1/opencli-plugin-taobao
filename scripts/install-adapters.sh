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

count=0
for f in "$SRC"/*.js; do
  if [[ "$f" != *".test.js" ]]; then
    node --check "$f"
    count=$((count + 1))
  fi
done

if [ "$count" -eq 0 ]; then
  echo "错误: 在 $SRC 中未找到 .js 适配器文件" >&2
  exit 2
fi

mkdir -p "$DEST"
for f in "$SRC"/*.js; do
  if [[ "$f" != *".test.js" ]]; then
    cp -p "$f" "$DEST"/
  fi
done

echo "成功同步 $count 个适配器 -> $DEST"

if command -v opencli >/dev/null 2>&1; then
  opencli daemon restart 2>/dev/null | grep -v '^⚠' | head -1 || true
  if opencli list --site taobao 2>/dev/null | grep -q 'taobao orders'; then
    echo "对账回执: opencli taobao orders 已成功加载并在运行态注册"
  else
    echo "警告: opencli 未能正确列出 taobao 命令" >&2
    exit 1
  fi
fi
