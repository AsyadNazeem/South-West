#!/bin/bash
set -Eeuo pipefail

SOURCE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

NODE="${SW_SEO_NODE:-$HOME/nodevenv/southwest-backend/26/bin/node}"
LIVE="${SW_SEO_LIVE:-$HOME/public_html}"
API="${SW_SEO_API:-https://api.southwest.lk/api}"
LOCK="${SW_SEO_LOCK:-$HOME/southwest-customer-publish.lock}"

RECOVERY="${SW_SEO_RECOVERY_ROOT:-$(dirname "$LIVE")/.$(basename "$LIVE")-seo-recovery}"
PUBLISHER_LOCK="${SW_SEO_PUBLISHER_LOCK:-$(dirname "$LIVE")/.$(basename "$LIVE")-seo-publisher.lock}"

MODE="${1:---dry-run}"

case "$MODE" in
    --dry-run|--publish|--recover-only) ;;
    *) echo "Invalid execution mode"; exit 1 ;;
esac

REVIEWED_ARGS=()
if (( $# )); then shift; fi
while (( $# )); do
    if [[ $# -lt 2 || ! ( $1 == --reviewed-catalog || $1 == --reviewed-landings || $1 == --reviewed-variants || $1 == --reviewed-variant-migrations ) || $2 != /* || ! -f $2 || $MODE == --recover-only ]]; then
        echo "Expected a reviewed inventory option and absolute file path"
        exit 1
    fi
    REVIEWED_ARGS+=("$1" "$2")
    shift 2
done

test -x "$NODE"
test -f "$LIVE/app-shell.html"
test -f "$SOURCE/scripts/generate-sitemap.mjs"

command -v flock >/dev/null

exec 9>"$LOCK"

if ! flock -n 9; then
    echo "SKIPPED: another publishing process holds the refresh lock."
    exit 75
fi

if [ "$MODE" = "--recover-only" ]; then
    python3 "$SOURCE/scripts/refresh-product-seo.py" \
        --live "$LIVE" \
        --recovery-root "$RECOVERY" \
        --lock "$PUBLISHER_LOCK" \
        --recover-only

    exit 0
fi

STAGE="$(mktemp -d "$HOME/seo-refresh.XXXXXX")"

trap 'rm -rf -- "$STAGE"' EXIT

mkdir -p "$STAGE/dist"

cp "$LIVE/app-shell.html" "$STAGE/dist/index.html"

echo "===== PRODUCT SEO REFRESH: $(date) ====="

cd "$STAGE"

SW_SEO_STRICT_REFRESH=1 \
SW_SEO_VARIANT_SNAPSHOTS="${SW_SEO_VARIANT_SNAPSHOTS:-0}" \
VITE_API_URL="$API" \
"$NODE" "$SOURCE/scripts/generate-sitemap.mjs"

ARGS=(
    --stage "$STAGE/dist"
    --live "$LIVE"
    --node "$NODE"
    --recovery-root "$RECOVERY"
    --lock "$PUBLISHER_LOCK"
)

if [ "${SW_SEO_VARIANT_SNAPSHOTS:-0}" = 1 ]; then
    ARGS+=(--variant-snapshots)
fi

if (( ${#REVIEWED_ARGS[@]} )); then
    ARGS+=("${REVIEWED_ARGS[@]}")
fi

if [ "$MODE" = "--publish" ]; then
    ARGS+=(--publish)
fi

python3 "$SOURCE/scripts/refresh-product-seo.py" "${ARGS[@]}"

echo "===== PRODUCT SEO REFRESH COMPLETE ====="
