#!/bin/bash
# Check that the public site is Zixuan and that both conversation paths are reachable.
set -euo pipefail

export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
BASE_URL="${ZIXUAN_PUBLIC_BASE_URL:-https://chat.culud.com}"
home_file="$(mktemp)"
trap 'rm -f "$home_file"' EXIT
home_status="$(curl -sS -o "$home_file" -w '%{http_code}' --max-time 20 "$BASE_URL/")"
if [ "$home_status" != 200 ]; then
  echo "public home unavailable: HTTP $home_status (502 means the web service or tunnel is down)" >&2
  exit 1
fi
grep -Eq '紫萱|Zixuan' "$home_file" || {
  echo "public home is not identified as Zixuan" >&2
  exit 1
}
status="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 20 "$BASE_URL/api/conversations")"
case "$status" in
  200) ;;
  401|403|405) ;; # auth or method responses prove the web route answered
  *) echo "conversation API unavailable: HTTP $status" >&2; exit 1 ;;
esac
runtime_status="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 20 "$BASE_URL/api/v1/conversations/")"
case "$runtime_status" in
  200) ;;
  401|403|405) ;; # auth or method responses prove the runtime route answered
  502) echo "conversation runtime is unavailable: HTTP 502" >&2; exit 1 ;;
  *) echo "conversation runtime unavailable: HTTP $runtime_status" >&2; exit 1 ;;
esac
printf 'public_home=200 web_conversation_api_http=%s runtime_conversation_api_http=%s\n' "$status" "$runtime_status"
