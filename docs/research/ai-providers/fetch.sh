#!/usr/bin/env bash
# Fetch a primary-source URL into docs/research/ai-providers/<slug>/<label>.*
# Usage: fetch.sh <slug> <label> <url>
set -u
slug="$1"
label="$2"
url="$3"
dir="$(cd "$(dirname "$0")" && pwd)/$slug"
mkdir -p "$dir"
stamp="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
status="$(curl -sS -L --max-time 35 --connect-timeout 15 \
  -A 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36' \
  -H 'Accept: text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8' \
  -D "$dir/$label.headers" -o "$dir/$label.body" \
  -w '%{http_code}\n%{url_effective}\n%{content_type}\n%{size_download}' "$url" 2>"$dir/$label.curlerr" || true)"
code="$(printf '%s\n' "$status" | sed -n '1p')"
final="$(printf '%s\n' "$status" | sed -n '2p')"
ctype="$(printf '%s\n' "$status" | sed -n '3p')"
size="$(printf '%s\n' "$status" | sed -n '4p')"
{
  printf 'requested_url: %s\n' "$url"
  printf 'final_url: %s\n' "$final"
  printf 'http_status: %s\n' "$code"
  printf 'content_type: %s\n' "$ctype"
  printf 'size_bytes: %s\n' "$size"
  printf 'fetched_at_utc: %s\n' "$stamp"
} > "$dir/$label.meta"
printf '%s\t%s\t%s\t%s\t%s\n' "$slug" "$label" "$code" "$size" "$url"
