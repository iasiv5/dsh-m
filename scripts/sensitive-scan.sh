#!/usr/bin/env bash
# sensitive-scan.sh —— 公开仓敏感面扫描（2026-12-16 retro 落地，与 review-charter 同源 pattern）。
#
# 用法：
#   bash scripts/sensitive-scan.sh <base-ref>        扫描 <base-ref>..HEAD 新增行（发版与产出评审）
#   bash scripts/sensitive-scan.sh --file <path>     扫描单个文件全文（计划评审）
#
# 退出码：0 零命中；1 命中敏感模式或参数错误。
set -u -o pipefail

CRED_RE='(api[_-]?key|secret|passw(or)?d|private key|sk-[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16}|xox[baprs]-|ghp_[A-Za-z0-9]{30,})'
ABSPATH_RE='/(home|Users)/[A-Za-z0-9_-]+/'

mode="diff"
target=""
if [ "${1:-}" = "--file" ]; then
  mode="file"
  target="${2:-}"
  [ -n "$target" ] && [ -f "$target" ] || { echo "用法：bash scripts/sensitive-scan.sh --file <path>" >&2; exit 1; }
elif [ -n "${1:-}" ]; then
  target="$1"
else
  echo "用法：bash scripts/sensitive-scan.sh <base-ref> | --file <path>" >&2
  exit 1
fi

scan_stream() {
  local label="$1"
  local input="$2"
  # 行内豁免：新增行含标记 `sensitive-scan:allow` 时跳过——用于语义必含敏感词的技术行
  # （如 URL 标准属性名 url.password；2026-12-17 #104 发版轮引入，每处使用附理由注释）
  input=$(printf '%s\n' "$input" | grep -v 'sensitive-scan:allow' || true)
  local cred_hits abs_hits
  cred_hits=$(printf '%s\n' "$input" | grep -inE "$CRED_RE" || true)
  abs_hits=$(printf '%s\n' "$input" | grep -nE "$ABSPATH_RE" || true)
  if [ -n "$cred_hits" ] || [ -n "$abs_hits" ]; then
    echo "✗ 敏感面命中（$label）：" >&2
    [ -n "$cred_hits" ] && { echo "  [凭据 pattern]" >&2; printf '%s\n' "$cred_hits" | head -20 | sed 's/^/    /' >&2; }
    [ -n "$abs_hits" ] && { echo "  [本机绝对路径]" >&2; printf '%s\n' "$abs_hits" | head -20 | sed 's/^/    /' >&2; }
    exit 1
  fi
  echo "✓ 敏感面零命中（$label）"
}

if [ "$mode" = "file" ]; then
  scan_stream "$target" "$(cat "$target")"
else
  added=$(git diff "${target}..HEAD" -- ':!scripts/sensitive-scan.sh' | grep -E '^\+[^+]' | grep -v 'sensitive-scan:allow' || true)
  scan_stream "${target}..HEAD" "$added"
fi
