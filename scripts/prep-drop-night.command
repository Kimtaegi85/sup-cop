#!/bin/bash
set -euo pipefail
export PATH="/Users/kimsmac/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
cd "/Users/kimsmac/.gemini/antigravity/scratch/sup-cop"
node scripts/prep-drop-night.mjs
echo ""
read -n 1 -s -r -p "완료 — 아무 키나 누르면 창이 닫힙니다..."
