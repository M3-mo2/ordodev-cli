#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="$ROOT/docs/opentui-frames"
SESSIONS=()
mkdir -p "$OUT"

cleanup() {
  for session in "${SESSIONS[@]}"; do
    tmux kill-session -t "$session" 2>/dev/null || true
  done
}
trap cleanup EXIT

node "$ROOT/opentui/scripts/build.mjs" >/dev/null

start_session() {
  local name="$1" cols="$2" rows="$3" env_prefix="${4:-}"
  SESSIONS+=("$name")
  tmux new-session -d -s "$name" -x "$cols" -y "$rows" \
    "cd '$ROOT' && ${env_prefix} node opentui/dist-opentui/demo.mjs"
}

wait_for() {
  local name="$1" needle="$2" tries="${3:-150}"
  for _ in $(seq 1 "$tries"); do
    if tmux capture-pane -t "$name" -p 2>/dev/null | grep -q -F -- "$needle"; then
      return 0
    fi
    sleep 0.1
  done
  echo "timeout waiting for '$needle' in $name" >&2
  return 1
}

capture() {
  local name="$1" file="$2"
  tmux capture-pane -t "$name" -p > "$OUT/$file"
}

capture_ansi() {
  local name="$1" file="$2"
  tmux capture-pane -t "$name" -e -p > "$OUT/$file"
}

# Launch / home views (static mascot for reproducible captures)
S="cap-launch-$$"
start_session "$S" 80 24 "ORDODEV_NO_ANIMATION=1 ORDODEV_OPENTUI_AUTOSTART=0"
wait_for "$S" "Welcome to OrdoDev"
sleep 0.2
capture "$S" "launch-80x24.txt"
capture_ansi "$S" "launch-80x24.ans"
tmux kill-session -t "$S" 2>/dev/null || true

S="cap-launch120-$$"
start_session "$S" 120 40 "ORDODEV_NO_ANIMATION=1 ORDODEV_OPENTUI_AUTOSTART=0"
wait_for "$S" "Welcome to OrdoDev"
sleep 0.2
capture "$S" "launch-120x40.txt"
capture_ansi "$S" "launch-120x40.ans"
tmux kill-session -t "$S" 2>/dev/null || true

S="cap-launch40-$$"
start_session "$S" 40 20 "ORDODEV_NO_ANIMATION=1 ORDODEV_OPENTUI_AUTOSTART=0"
wait_for "$S" "Welcome to OrdoDev"
sleep 0.2
capture "$S" "launch-40x20.txt"
capture_ansi "$S" "launch-40x20.ans"
tmux kill-session -t "$S" 2>/dev/null || true

S="cap-launch-ascii-$$"
start_session "$S" 80 24 "ORDODEV_ASCII=1 ORDODEV_NO_ANIMATION=1 ORDODEV_OPENTUI_AUTOSTART=0"
wait_for "$S" "Welcome to OrdoDev"
sleep 0.2
capture "$S" "launch-ascii-80x24.txt"
tmux kill-session -t "$S" 2>/dev/null || true

# Slash palette
S="cap-palette-$$"
start_session "$S" 80 24 "ORDODEV_OPENTUI_AUTOSTART=0"
wait_for "$S" "Welcome to OrdoDev"
tmux send-keys -t "$S" -l '/'
sleep 0.35
capture "$S" "palette-80x24.txt"
tmux kill-session -t "$S" 2>/dev/null || true

# Mention popup
S="cap-mention-$$"
start_session "$S" 80 24 "ORDODEV_OPENTUI_AUTOSTART=0"
wait_for "$S" "Welcome to OrdoDev"
tmux send-keys -t "$S" -l 'hello @src'
sleep 0.4
capture "$S" "mention-80x24.txt"
tmux kill-session -t "$S" 2>/dev/null || true

# Approval panel (manual stub via /approval)
S="cap-approval-$$"
start_session "$S" 80 24 "ORDODEV_OPENTUI_AUTOSTART=0"
wait_for "$S" "Welcome to OrdoDev"
tmux send-keys -t "$S" -l '/app'
sleep 0.3
tmux send-keys -t "$S" Enter
sleep 0.2
tmux send-keys -t "$S" Enter
wait_for "$S" "Would you like to run"
sleep 0.2
capture "$S" "approval-80x24.txt"
tmux kill-session -t "$S" 2>/dev/null || true

# Session picker
S="cap-sessions-$$"
start_session "$S" 80 24 "ORDODEV_OPENTUI_AUTOSTART=0"
wait_for "$S" "Welcome to OrdoDev"
tmux send-keys -t "$S" -l '/sess'
sleep 0.3
tmux send-keys -t "$S" Enter
sleep 0.2
tmux send-keys -t "$S" Enter
wait_for "$S" "Sessions"
sleep 0.2
capture "$S" "sessions-80x24.txt"
tmux kill-session -t "$S" 2>/dev/null || true

# Error card + notice
S="cap-errors-$$"
start_session "$S" 80 24 "ORDODEV_OPENTUI_AUTOSTART=0"
wait_for "$S" "Welcome to OrdoDev"
tmux send-keys -t "$S" -l '/errors'
sleep 0.3
tmux send-keys -t "$S" Enter
sleep 0.2
tmux send-keys -t "$S" Enter
wait_for "$S" "Error"
sleep 0.2
capture "$S" "errors-80x24.txt"
tmux kill-session -t "$S" 2>/dev/null || true

# Scripted streaming demo at 80x24
S="cap-chat-$$"
start_session "$S" 80 24
wait_for "$S" "Thinking"
sleep 0.2
capture "$S" "chat-reasoning-80x24.txt"
wait_for "$S" "Would you like to run the following command?"
sleep 0.1
capture "$S" "approval-scripted-80x24.txt"
wait_for "$S" "Write hello.py"
sleep 0.3
capture "$S" "chat-tools-80x24.txt"
wait_for "$S" "Demo complete" 250
sleep 0.25
capture "$S" "chat-final-80x24.txt"
capture_ansi "$S" "chat-final-80x24.ans"
tmux kill-session -t "$S" 2>/dev/null || true

# 120x40 final + resize proof
S="cap-120-$$"
start_session "$S" 120 40
wait_for "$S" "Demo complete" 250
sleep 0.25
capture "$S" "chat-final-120x40.txt"
tmux resize-window -t "$S" -x 80 -y 24
sleep 0.8
capture "$S" "resize-80x24-after-120x40.txt"
tmux resize-window -t "$S" -x 40 -y 20
sleep 0.8
capture "$S" "resize-40x20-after-120x40.txt"
tmux kill-session -t "$S" 2>/dev/null || true

# 40x20 scripted final
S="cap-40-$$"
start_session "$S" 40 20
wait_for "$S" "Demo complete" 250
sleep 0.25
capture "$S" "chat-final-40x20.txt"
tmux kill-session -t "$S" 2>/dev/null || true

echo "Captured frames in $OUT"
