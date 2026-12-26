#!/bin/bash
# Check that the public site is Zixuan and that its conversation API is reachable.
set -euo pipefail
BASE_URL="${ZIXUAN_PUBLIC_BASE_URL:-https://chat.culud.com}"
body="$(curl -fsSL --max-time 20 "$BASE_URL/" )"
printf '%s' "$body" | rg -q '紫萱|Zixuan' || {
  echo "public home is not identified as Zixuan" >&2
  exit 1
}
status="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 20 "$BASE_URL/api/conversations")"
case "$status" in
  200|401|403|405) ;;
  *) echo "conversation API unavailable: HTTP $status" >&2; exit 1 ;;
esac
printf 'public_home=ok conversation_api_http=%s\n' "$status"
