#!/bin/bash
set -Eeuo pipefail

SOURCE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

NODE="${SW_SEO_NODE:-$HOME/nodevenv/southwest-backend/26/bin/node}"
LIVE="${SW_SEO_LIVE:-$HOME/public_html}"
API="${SW_SEO_API:-https://api.southwest.lk/api}"
LOCK="${SW_SEO_LOCK:-$HOME/southwest-customer-publish.lock}"

MODE="${1:---dry-run}"

case "$MODE" in
    --dry-run|--publish) ;;
    *) echo "Invalid execution mode"; exit 1 ;;
esac

test -x "$NODE"
test -f "$LIVE/app-shell.html"
test -f "$SOURCE/scripts/generate-sitemap.mjs"

command -v flock >/dev/null

exec 9>"$LOCK"

if ! flock -n 9; then
    echo "Another publishing process is running. Skipping."
    exit 0
fi

STAGE="$(mktemp -d "$HOME/seo-refresh.XXXXXX")"

trap 'rm -rf -- "$STAGE"' EXIT

mkdir -p "$STAGE/dist"

cp "$LIVE/app-shell.html" "$STAGE/dist/index.html"

echo "===== PRODUCT SEO REFRESH: $(date) ====="

cd "$STAGE"

SW_SEO_STRICT_REFRESH=1 \
VITE_API_URL="$API" \
"$NODE" "$SOURCE/scripts/generate-sitemap.mjs"

ARGS=(
    --stage "$STAGE/dist"
    --live "$LIVE"
)

if [ "$MODE" = "--publish" ]; then
    ARGS+=(--publish)
fi

python3 "$SOURCE/scripts/refresh-product-seo.py" "${ARGS[@]}"

echo "===== PRODUCT SEO REFRESH COMPLETE ====="
