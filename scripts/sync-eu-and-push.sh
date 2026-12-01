#!/usr/bin/env bash
set -euo pipefail

export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
REPO="/Users/kimsmac/.gemini/antigravity/scratch/sup-cop"
cd "$REPO"

echo "[$(date '+%Y-%m-%d %H:%M:%S %Z')] sync-eu start"
git -c credential.helper= -c credential.helper='!gh auth git-credential' fetch origin main --quiet || true

node scripts/fetch-droplist.mjs

if git diff --quiet -- droplist.json; then
  echo "[$(date '+%Y-%m-%d %H:%M:%S %Z')] droplist.json unchanged"
  exit 0
fi

# 원격 커밋이 앞서 있으면 droplist.json 외 파일은 건드리지 않고 안전 rebase
git -c credential.helper= -c credential.helper='!gh auth git-credential' pull --rebase --autostash origin main --quiet || true
node scripts/fetch-droplist.mjs

if git diff --quiet -- droplist.json; then
  echo "[$(date '+%Y-%m-%d %H:%M:%S %Z')] droplist.json already synced after rebase"
  exit 0
fi

git add droplist.json
git -c user.name="Kimtaegi85" -c user.email="kimtaegi85@gmail.com" commit -m "droplist: auto EU drop sync (Mac)" -- droplist.json
git -c credential.helper= -c credential.helper='!gh auth git-credential' push origin main
echo "[$(date '+%Y-%m-%d %H:%M:%S %Z')] pushed updated droplist.json"
