#!/usr/bin/env bash
set -euo pipefail

export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
REPO="/Users/kimsmac/.gemini/antigravity/scratch/sup-cop"
GH_USER="Kimtaegi85"

TMP_DIR="$(mktemp -d /tmp/sup-cop-eu-sync.XXXXXX)"
chmod 700 "$TMP_DIR"
WT_DIR="$TMP_DIR/wt"

cleanup() {
  git -C "$REPO" worktree remove --force "$WT_DIR" >/dev/null 2>&1 || true
  rm -rf "$TMP_DIR"
  git -C "$REPO" worktree prune >/dev/null 2>&1 || true
}
trap cleanup EXIT

CRED_HELPER="$TMP_DIR/git-cred.sh"
cat > "$CRED_HELPER" <<EOF
#!/usr/bin/env bash
[ "\${1:-}" = "get" ] || exit 0
TOK="\$(gh auth token --user "$GH_USER" 2>/dev/null || true)"
[ -n "\$TOK" ] || exit 1
printf 'username=%s\npassword=%s\n' "$GH_USER" "\$TOK"
EOF
chmod 700 "$CRED_HELPER"

git_auth() {
  git -C "$1" -c credential.helper= -c "credential.helper=$CRED_HELPER" "${@:2}"
}

echo "[$(date '+%Y-%m-%d %H:%M:%S %Z')] sync-eu start"
git_auth "$REPO" fetch origin main --quiet

pushed=0
for attempt in 1 2; do
  if [ ! -d "$WT_DIR" ]; then
    git -C "$REPO" worktree add --detach --quiet "$WT_DIR" origin/main
  else
    git_auth "$REPO" fetch origin main --quiet
    git -C "$WT_DIR" reset --hard origin/main --quiet
  fi

  (cd "$WT_DIR" && node scripts/fetch-droplist.mjs)

  if git -C "$WT_DIR" diff --quiet -- droplist.json; then
    echo "[$(date '+%Y-%m-%d %H:%M:%S %Z')] droplist.json unchanged"
    break
  fi

  git -C "$WT_DIR" add droplist.json
  git -C "$WT_DIR" -c user.name="Kimtaegi85" -c user.email="kimtaegi85@gmail.com" \
    commit -m "droplist: auto EU drop sync (Mac)" -- droplist.json --quiet

  if git_auth "$WT_DIR" push origin HEAD:main --quiet; then
    echo "[$(date '+%Y-%m-%d %H:%M:%S %Z')] pushed updated droplist.json"
    pushed=1
    break
  fi

  if [ "$attempt" -eq 1 ]; then
    echo "[$(date '+%Y-%m-%d %H:%M:%S %Z')] push race detected, retrying after origin/main refresh"
  else
    echo "[$(date '+%Y-%m-%d %H:%M:%S %Z')] push failed after retry" >&2
    exit 1
  fi
done

# 로컬 main 이 깨끗할 때만 fast-forward 반영 (작업 중인 변경사항 보호)
if [ "$(git -C "$REPO" symbolic-ref --short HEAD 2>/dev/null || true)" = "main" ] && \
   git -C "$REPO" diff --quiet && git -C "$REPO" diff --cached --quiet; then
  git -C "$REPO" merge --ff-only origin/main --quiet >/dev/null 2>&1 || true
fi
exit 0
