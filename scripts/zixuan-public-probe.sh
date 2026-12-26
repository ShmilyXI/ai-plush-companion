#!/bin/bash
# Check that the public site is Zixuan and that both conversation paths reach their services.
#
# Runtime check: the proxy forwards only the /api/v1/conversations/ prefix to the conversation
# runtime, and the only route the runtime serves under it is the WebSocket stream
# /api/v1/conversations/{id}/stream. A plain GET on the bare prefix gets the runtime's own 404, which
# is hard to tell apart from a proxy 404. So the probe opens a real WebSocket handshake to a random
# conversation id with an invalid token. A healthy runtime answers 101 with a Sec-WebSocket-Accept
# computed from our random key, then sends {"type":"error","details":{"code":"unauthorized"}} and
# closes. Neither the proxy nor the tunnel can produce that: their failures are HTTP errors (502/504)
# with no upgrade, and the web app is not on this path. The token is checked locally by the runtime,
# so the probe makes no manager-api, model or speech calls.
set -euo pipefail

export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
BASE_URL="${ZIXUAN_PUBLIC_BASE_URL:-https://chat.culud.com}"
home_file="$(mktemp)"
trap 'rm -f "$home_file"' EXIT
home_status="$(curl -sS -o "$home_file" -w '%{http_code}' --max-time 20 "$BASE_URL/" || true)"
if [ "$home_status" != 200 ]; then
  echo "public home unavailable: HTTP ${home_status:-000} (502 means the web service or tunnel is down)" >&2
  exit 1
fi
grep -Eq '紫萱|Zixuan' "$home_file" || {
  echo "public home is not identified as Zixuan" >&2
  exit 1
}
status="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 20 "$BASE_URL/api/conversations" || true)"
case "$status" in
  200) ;;
  401|403|405) ;; # auth or method responses prove the web route answered
  *) echo "conversation API unavailable: HTTP ${status:-000}" >&2; exit 1 ;;
esac
runtime="$(python3 -I - "$BASE_URL" <<'PYEOF'
import base64, hashlib, json, os, socket, ssl, sys, urllib.parse

GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
url = urllib.parse.urlsplit(sys.argv[1])
secure = url.scheme == "https"
host = url.hostname
port = url.port or (443 if secure else 80)
path = f"/api/v1/conversations/probe-{os.urandom(6).hex()}/stream"
key = base64.b64encode(os.urandom(16)).decode()
expected_accept = base64.b64encode(hashlib.sha1((key + GUID).encode()).digest()).decode()

def finish(result, http="000"):
    print(f"runtime_ws={result} runtime_http={http}")
    sys.exit(0)

try:
    raw = socket.create_connection((host, port), timeout=15)
    sock = ssl.create_default_context().wrap_socket(raw, server_hostname=host) if secure else raw
    sock.settimeout(15)
    host_header = url.netloc.rsplit("@", 1)[-1]
    sock.sendall((
        f"GET {path} HTTP/1.1\r\nHost: {host_header}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
        f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: bearer.probe-invalid\r\n"
        "User-Agent: zixuan-public-probe\r\n\r\n").encode())
    data = b""
    while b"\r\n\r\n" not in data and len(data) < 65536:
        chunk = sock.recv(4096)
        if not chunk:
            break
        data += chunk
    head, _, rest = data.partition(b"\r\n\r\n")
    lines = head.decode("latin-1").split("\r\n")
    parts = lines[0].split(" ") if lines and lines[0] else []
    http = parts[1] if len(parts) > 1 else "000"
    if http != "101":
        finish("no_upgrade", http)
    headers = {k.strip().lower(): v.strip() for k, _, v in (line.partition(":") for line in lines[1:])}
    if headers.get("sec-websocket-accept") != expected_accept:
        finish("bad_accept", http)

    def need(n):
        global rest
        while len(rest) < n:
            chunk = sock.recv(4096)
            if not chunk:
                raise EOFError
            rest += chunk
        value, rest = rest[:n], rest[n:]
        return value

    first, second = need(2)
    length = second & 0x7F
    if length == 126:
        length = int.from_bytes(need(2), "big")
    elif length == 127:
        length = int.from_bytes(need(8), "big")
    if second & 0x80:
        need(4)  # servers never mask; tolerate it anyway
    payload = need(length)
    if first & 0x0F != 1:
        finish("unexpected_frame", http)
    event = json.loads(payload.decode("utf-8"))
    code = (event.get("details") or {}).get("code")
    finish("ok" if event.get("type") == "error" and code == "unauthorized" else "unexpected_event", http)
except SystemExit:
    raise
except Exception as error:
    finish(f"error_{type(error).__name__}")
PYEOF
)" || runtime="runtime_ws=error_python runtime_http=000"
case "$runtime" in
  "runtime_ws=ok "*) ;;
  *) echo "conversation runtime unavailable: $runtime" >&2; exit 1 ;;
esac
printf 'public_home=200 web_conversation_api_http=%s %s\n' "$status" "$runtime"
