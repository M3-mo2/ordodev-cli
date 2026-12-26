#!/usr/bin/env bash
# PTY/tmux e2e for the real OpenTUI app (deterministic fake controller; no network).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${CAPTURE_DIR:-$(mktemp -d /tmp/ordodev-opentui-e2e-XXXXXX)}"
mkdir -p "$OUT"

if ! command -v tmux >/dev/null 2>&1; then
  echo "SKIP: tmux not available" >&2
  exit 2
fi

WORK_DIR="$(mktemp -d /tmp/ordodev-opentui-work-XXXXXX)"
mkdir -p "$WORK_DIR/tmux"
export TMUX_TMPDIR="$WORK_DIR/tmux"
TMUX_SOCKET="ordodev-otui-$$-$RANDOM"
tmux() { command tmux -L "$TMUX_SOCKET" "$@"; }

SESSIONS=()
FAILED=0
MOCK_PID=""
CLEANUP_DIRS=()
START_SECONDS=$SECONDS
MAX_SECONDS="${ORDODEV_E2E_MAX_SECONDS:-150}"

cleanup() {
  local status=$?
  for session in "${SESSIONS[@]}"; do
    tmux kill-session -t "$session" 2>/dev/null || true
  done
  tmux kill-server 2>/dev/null || true
  if [ -n "$MOCK_PID" ]; then
    kill "$MOCK_PID" 2>/dev/null || true
    wait "$MOCK_PID" 2>/dev/null || true
  fi
  for dir in "${CLEANUP_DIRS[@]}"; do
    rm -rf "$dir"
  done
  rm -rf "$WORK_DIR"
  return "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if [ ! -f "$ROOT/dist/opentui/app.mjs" ]; then
  BUILD_LOCK="/tmp/ordodev-opentui-build-$(id -u)-$(printf '%s' "$ROOT" | cksum | cut -d' ' -f1).lock"
  (
    flock 9
    if [ ! -f "$ROOT/dist/opentui/app.mjs" ]; then
      (cd "$ROOT" && node scripts/build-opentui.mjs >/dev/null)
    fi
  ) 9>"$BUILD_LOCK"
fi

deadline_exceeded() {
  [ $((SECONDS - START_SECONDS)) -ge "$MAX_SECONDS" ]
}

report_wait_failure() {
  local message="$1" name="$2"
  echo "FAIL: $message" >&2
  tmux capture-pane -t "$name" -p >&2 || true
  if [ -f "$OUT/cli-stderr.log" ]; then
    echo "--- cli-stderr.log ---" >&2
    cat "$OUT/cli-stderr.log" >&2 || true
  fi
  FAILED=1
}

new_session() {
  local name="$1" cols="$2" rows="$3" cmd="$4"
  SESSIONS+=("$name")
  tmux new-session -d -s "$name" -x "$cols" -y "$rows" "cd '$ROOT' && $cmd"
}

wait_for() {
  local name="$1" needle="$2" tries="${3:-600}"
  local i=0
  while [ "$i" -lt "$tries" ]; do
    if tmux capture-pane -t "$name" -p 2>/dev/null | grep -q -F -- "$needle"; then
      return 0
    fi
    if deadline_exceeded; then
      report_wait_failure "timeout (global ${MAX_SECONDS}s) waiting for '$needle' in $name" "$name"
      return 1
    fi
    sleep 0.05
    i=$((i + 1))
  done
  report_wait_failure "timeout waiting for '$needle' in $name" "$name"
  return 1
}

wait_for_absent() {
  local name="$1" needle="$2" tries="${3:-600}"
  local i=0
  while [ "$i" -lt "$tries" ]; do
    if ! tmux capture-pane -t "$name" -p 2>/dev/null | grep -q -F -- "$needle"; then
      return 0
    fi
    if deadline_exceeded; then
      report_wait_failure "timeout (global ${MAX_SECONDS}s) waiting for '$needle' to disappear in $name" "$name"
      return 1
    fi
    sleep 0.05
    i=$((i + 1))
  done
  report_wait_failure "timeout waiting for '$needle' to disappear in $name" "$name"
  return 1
}

wait_for_regex() {
  local name="$1" pattern="$2" tries="${3:-600}"
  local i=0
  while [ "$i" -lt "$tries" ]; do
    if tmux capture-pane -t "$name" -p 2>/dev/null | grep -Eq -- "$pattern"; then
      return 0
    fi
    if deadline_exceeded; then
      report_wait_failure "timeout (global ${MAX_SECONDS}s) waiting for /$pattern/ in $name" "$name"
      return 1
    fi
    sleep 0.05
    i=$((i + 1))
  done
  report_wait_failure "timeout waiting for /$pattern/ in $name" "$name"
  return 1
}

wait_for_pane_size() {
  local name="$1" cols="$2" rows="$3" tries="${4:-600}"
  local i=0 size=""
  while [ "$i" -lt "$tries" ]; do
    size="$(tmux display-message -p -t "$name" '#{pane_width}x#{pane_height}' 2>/dev/null || true)"
    if [ "$size" = "${cols}x${rows}" ]; then
      return 0
    fi
    if deadline_exceeded; then
      report_wait_failure "timeout (global ${MAX_SECONDS}s) waiting for pane ${cols}x${rows} in $name (got $size)" "$name"
      return 1
    fi
    sleep 0.05
    i=$((i + 1))
  done
  report_wait_failure "timeout waiting for pane ${cols}x${rows} in $name (got $size)" "$name"
  return 1
}

wait_for_pane_change() {
  local name="$1" reference="$2" tries="${3:-600}"
  local ref current i=0
  ref="$(cat "$reference")"
  while [ "$i" -lt "$tries" ]; do
    current="$(tmux capture-pane -t "$name" -p 2>/dev/null || true)"
    if [ -n "$current" ] && [ "$current" != "$ref" ]; then
      return 0
    fi
    if deadline_exceeded; then
      report_wait_failure "timeout (global ${MAX_SECONDS}s) waiting for pane change in $name" "$name"
      return 1
    fi
    sleep 0.05
    i=$((i + 1))
  done
  report_wait_failure "timeout waiting for pane change in $name" "$name"
  return 1
}

wait_for_session_exit() {
  local name="$1" tries="${2:-600}"
  local i=0
  while tmux has-session -t "$name" 2>/dev/null; do
    if deadline_exceeded; then
      report_wait_failure "timeout (global ${MAX_SECONDS}s) waiting for session $name to exit" "$name"
      return 1
    fi
    if [ "$i" -ge "$tries" ]; then
      report_wait_failure "timeout waiting for session $name to exit" "$name"
      return 1
    fi
    sleep 0.05
    i=$((i + 1))
  done
  return 0
}

wait_for_file() {
  local file="$1" needle="$2" tries="${3:-600}"
  local i=0
  while [ "$i" -lt "$tries" ]; do
    if [ -f "$file" ] && grep -q -F -- "$needle" "$file"; then
      return 0
    fi
    if deadline_exceeded; then
      echo "FAIL: timeout (global ${MAX_SECONDS}s) waiting for '$needle' in $file" >&2
      if [ -f "$file" ]; then cat "$file" >&2 || true; fi
      FAILED=1
      return 1
    fi
    sleep 0.05
    i=$((i + 1))
  done
  echo "FAIL: timeout waiting for '$needle' in $file" >&2
  if [ -f "$file" ]; then cat "$file" >&2 || true; fi
  FAILED=1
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

assert_contains() {
  local file="$1" needle="$2"
  if ! grep -q -F -- "$needle" "$OUT/$file"; then
    echo "FAIL: $file missing '$needle'" >&2
    cat "$OUT/$file" >&2
    FAILED=1
  fi
}

assert_no_internal_tools() {
  local file="$1"
  if grep -Eq 'run_command|read_file|write_file|edit_file|list_files|todowrite|todoread|(^|[^A-Za-z_])grep([^A-Za-z_]|$)' "$OUT/$file"; then
    echo "FAIL: $file leaked an internal tool name" >&2
    grep -En 'run_command|read_file|write_file|edit_file|list_files|todowrite|todoread|(^|[^A-Za-z_])grep([^A-Za-z_]|$)' "$OUT/$file" >&2 || true
    FAILED=1
  fi
}

assert_matches() {
  local file="$1" pattern="$2"
  if ! grep -Eq -- "$pattern" "$OUT/$file"; then
    echo "FAIL: $file does not match /$pattern/" >&2
    cat "$OUT/$file" >&2
    FAILED=1
  fi
}

assert_not_contains() {
  local file="$1" needle="$2"
  if grep -q -F -- "$needle" "$OUT/$file"; then
    echo "FAIL: $file unexpectedly contains '$needle'" >&2
    FAILED=1
  fi
}

# 1) Launch + palette + mention at 80x24
S="e2e-launch-$$"
new_session "$S" 80 24 "node tests/opentui/fakeApp.mjs"
wait_for "$S" "Welcome to OrdoDev"
wait_for "$S" "What can I do for you?"
wait_for "$S" "Ordo · ctx 1% · 18.50 cr"
wait_for "$S" "? for shortcuts"
wait_for "$S" "❯  ▏What can I do for you?"
capture "$S" "launch-80x24.txt"
capture_ansi "$S" "launch-80x24.ans"
assert_contains "launch-80x24.txt" "What can I do for you?"
assert_contains "launch-80x24.txt" "Welcome to OrdoDev"
assert_contains "launch-80x24.txt" "▒"
assert_contains "launch-80x24.txt" "? for shortcuts"
assert_contains "launch-80x24.txt" "❯  ▏What can I do for you?"
assert_contains "launch-80x24.txt" "Ordo · ctx 1% · 18.50 cr"
assert_not_contains "launch-80x24.txt" "sess cli-"
tmux send-keys -t "$S" -l '/'
wait_for "$S" "Show commands and keybindings"
wait_for "$S" "/sessions"
wait_for "$S" "/usage"
wait_for_absent "$S" "▏"
capture "$S" "palette-80x24.txt"
capture_ansi "$S" "palette-80x24.ans"
assert_contains "palette-80x24.txt" "/sessions"
assert_contains "palette-80x24.txt" "/usage"
assert_not_contains "palette-80x24.txt" "/context"
assert_not_contains "palette-80x24.txt" "▏"
tmux send-keys -t "$S" Escape
wait_for_absent "$S" "Show commands and keybindings"
tmux send-keys -t "$S" BSpace
wait_for "$S" "❯  ▏What can I do for you?"
tmux send-keys -t "$S" -l 'hello @src'
wait_for "$S" "@src/"
capture "$S" "mention-80x24.txt"
assert_contains "mention-80x24.txt" "@src/"
tmux send-keys -t "$S" C-q
wait_for_session_exit "$S"

# 1b) Launch frames at 120x40 and 40x20 (full robot + compact robot, attached compact footer)
S="e2e-launch120-$$"
new_session "$S" 120 40 "ORDODEV_NO_ANIMATION=1 node tests/opentui/fakeApp.mjs"
wait_for "$S" "Welcome to OrdoDev"
wait_for "$S" "What can I do for you?"
wait_for "$S" "? for shortcuts"
capture "$S" "launch-120x40.txt"
assert_contains "launch-120x40.txt" "What can I do for you?"
assert_contains "launch-120x40.txt" "Welcome to OrdoDev"
tmux send-keys -t "$S" -l '/'
wait_for "$S" "Show commands and keybindings"
wait_for "$S" "/usage"
wait_for_absent "$S" "▏"
capture "$S" "palette-120x40.txt"
assert_contains "palette-120x40.txt" "/usage"
tmux send-keys -t "$S" Escape
wait_for_absent "$S" "Show commands and keybindings"
tmux send-keys -t "$S" BSpace
wait_for "$S" "❯  ▏What can I do for you?"
tmux resize-window -t "$S" -x 80 -y 24
wait_for_pane_size "$S" 80 24
wait_for_pane_change "$S" "$OUT/launch-120x40.txt"
wait_for "$S" "What can I do for you?"
wait_for "$S" "? for shortcuts"
capture "$S" "launch-resized-80x24.txt"
assert_contains "launch-resized-80x24.txt" "What can I do for you?"
assert_contains "launch-resized-80x24.txt" "? for shortcuts"
tmux send-keys -t "$S" C-q
wait_for_session_exit "$S"

S="e2e-launch40-$$"
new_session "$S" 40 20 "ORDODEV_NO_ANIMATION=1 node tests/opentui/fakeApp.mjs"
wait_for "$S" "Welcome to OrdoDev"
wait_for "$S" "What can I do for you?"
wait_for "$S" "? shortcuts"
capture "$S" "launch-40x20.txt"
assert_contains "launch-40x20.txt" "What can I do for you?"
assert_contains "launch-40x20.txt" "? shortcuts"
tmux send-keys -t "$S" C-q
wait_for_session_exit "$S"

# 1c) Prompt glyph, line caret (LTR + RTL Arabic draft) at 80x24
S="e2e-caret-$$"
new_session "$S" 80 24 "ORDODEV_NO_ANIMATION=1 node tests/opentui/fakeApp.mjs"
wait_for "$S" "Welcome to OrdoDev"
wait_for "$S" "❯  ▏What can I do for you?"
tmux send-keys -t "$S" -l 'hello'
wait_for "$S" "❯  hello▏"
capture "$S" "cursor-80x24.txt"
assert_contains "cursor-80x24.txt" "❯  hello▏"
tmux send-keys -t "$S" Left Left
wait_for "$S" "❯  hel▏lo"
capture "$S" "cursor-moved-80x24.txt"
assert_contains "cursor-moved-80x24.txt" "❯  hel▏lo"
tmux send-keys -t "$S" End
tmux send-keys -t "$S" BSpace BSpace BSpace BSpace BSpace
wait_for "$S" "❯  ▏What can I do for you?"
tmux send-keys -t "$S" -l 'ده شمال'
wait_for "$S" "▏لامش هد"
capture "$S" "arabic-draft-80x24.txt"
assert_contains "arabic-draft-80x24.txt" "▏لامش هد"
tmux send-keys -t "$S" C-q
wait_for_session_exit "$S"

# 1d) Palette anchored above the input in an active conversation at 80x24
S="e2e-palette-active-$$"
new_session "$S" 80 24 "FAKE_PREFILL=1 ORDODEV_NO_ANIMATION=1 node tests/opentui/fakeApp.mjs"
wait_for "$S" "hello.py"
wait_for "$S" "❯  ▏What can I do for you?"
tmux send-keys -t "$S" -l '/'
wait_for "$S" "Show commands and keybindings"
wait_for "$S" "/usage"
wait_for_absent "$S" "▏"
capture "$S" "palette-active-80x24.txt"
assert_contains "palette-active-80x24.txt" "/usage"
assert_contains "palette-active-80x24.txt" "Ordo · …"
tmux send-keys -t "$S" Escape
wait_for_absent "$S" "Show commands and keybindings"
tmux send-keys -t "$S" BSpace
wait_for "$S" "❯  ▏What can I do for you?"
tmux send-keys -t "$S" C-q
wait_for_session_exit "$S"

# 2) Arabic chat + tools + approval + final table/code at 80x24
S="e2e-chat-$$"
new_session "$S" 80 24 "ORDODEV_OPENTUI_PROBE='$OUT/probe.jsonl' node tests/opentui/fakeApp.mjs"
wait_for "$S" "Welcome to OrdoDev"
wait_for "$S" "❯  ▏What can I do for you?"
tmux send-keys -t "$S" -l 'اعمل ملف hello.py واشرح النتيجة'
wait_for "$S" "hello.py"
tmux send-keys -t "$S" Enter
wait_for "$S" "Thinking"
capture "$S" "chat-reasoning-80x24.txt"
wait_for "$S" "$ python hello.py"
wait_for "$S" "Yes, proceed (y)"
wait_for "$S" "Write hello.py"
capture "$S" "approval-80x24.txt"
assert_contains "approval-80x24.txt" "python hello.py"
assert_contains "approval-80x24.txt" "Yes, proceed (y)"
assert_contains "approval-80x24.txt" "Write hello.py"
tmux send-keys -t "$S" -l 'y'
wait_for "$S" "print(greeting"
wait_for "$S" "? for shortcuts"
capture "$S" "chat-80x24.txt"
assert_no_internal_tools "approval-80x24.txt"
assert_no_internal_tools "chat-80x24.txt"
assert_contains "chat-80x24.txt" "┌"
assert_contains "chat-80x24.txt" "python"
assert_contains "chat-80x24.txt" "hello.py"
tmux send-keys -t "$S" C-q
wait_for_file "$OUT/probe.jsonl" '"event":"destroy"'
wait_for_session_exit "$S"

# 2b) Local command output is transient: /usage clears when the next AI message is sent
S="e2e-usage-$$"
new_session "$S" 80 24 "node tests/opentui/fakeApp.mjs"
wait_for "$S" "Welcome to OrdoDev"
wait_for "$S" "❯  ▏What can I do for you?"
tmux send-keys -t "$S" -l '/usage'
wait_for "$S" "/usage"
tmux send-keys -t "$S" Enter
wait_for "$S" "Usage"
wait_for "$S" "Balance   18.50"
capture "$S" "usage-80x24.txt"
assert_contains "usage-80x24.txt" "Usage"
assert_contains "usage-80x24.txt" "Balance   18.50 cr"
tmux send-keys -t "$S" -l 'hello'
wait_for "$S" "❯  hello▏"
tmux send-keys -t "$S" Enter
wait_for_absent "$S" "Balance   18.50"
wait_for_absent "$S" "Session   1200"
wait_for "$S" "hello"
capture "$S" "after-usage-80x24.txt"
assert_contains "after-usage-80x24.txt" "hello"
assert_not_contains "after-usage-80x24.txt" "Usage"
assert_not_contains "after-usage-80x24.txt" "Balance   18.50"
assert_not_contains "after-usage-80x24.txt" "Session   1200"
tmux send-keys -t "$S" C-q
wait_for_session_exit "$S"

# 2c) Idle Esc is arm-only: single Esc shows hint, double Esc quits, expired window re-arms
S="e2e-esc-$$"
new_session "$S" 80 24 "node tests/opentui/fakeApp.mjs; code=\$?; sleep 0.2; echo ESC_EXIT:\$code; sleep 5"
wait_for "$S" "Welcome to OrdoDev"
wait_for "$S" "❯  ▏What can I do for you?"
tmux send-keys -t "$S" Escape
wait_for "$S" "esc again to quit"
capture "$S" "esc-once-80x24.txt"
assert_contains "esc-once-80x24.txt" "esc again to quit"
assert_not_contains "esc-once-80x24.txt" "ESC_EXIT:"
wait_for_absent "$S" "esc again to quit"
capture "$S" "esc-expired-80x24.txt"
assert_contains "esc-expired-80x24.txt" "Welcome to OrdoDev"
assert_not_contains "esc-expired-80x24.txt" "esc again to quit"
tmux send-keys -t "$S" Escape
wait_for "$S" "esc again to quit"
capture "$S" "esc-rearmed-80x24.txt"
assert_contains "esc-rearmed-80x24.txt" "esc again to quit"
assert_not_contains "esc-rearmed-80x24.txt" "ESC_EXIT:"
tmux send-keys -t "$S" Escape
wait_for "$S" "ESC_EXIT:0"
capture "$S" "esc-twice-80x24.txt"
assert_contains "esc-twice-80x24.txt" "ESC_EXIT:0"
tmux kill-session -t "$S" 2>/dev/null || true

# 2d) Double Ctrl+C quits (idle), never interrupts on first press
S="e2e-ctrlc-$$"
new_session "$S" 80 24 "node tests/opentui/fakeApp.mjs; code=\$?; sleep 0.2; echo CTRLC_EXIT:\$code; sleep 5"
wait_for "$S" "Welcome to OrdoDev"
wait_for "$S" "❯  ▏What can I do for you?"
tmux send-keys -t "$S" C-c
wait_for "$S" "Ctrl+C again to quit"
capture "$S" "ctrlc-once-80x24.txt"
assert_contains "ctrlc-once-80x24.txt" "Ctrl+C again to quit"
assert_not_contains "ctrlc-once-80x24.txt" "CTRLC_EXIT:"
tmux send-keys -t "$S" C-c
wait_for "$S" "CTRLC_EXIT:0"
capture "$S" "ctrlc-twice-80x24.txt"
assert_contains "ctrlc-twice-80x24.txt" "CTRLC_EXIT:0"
tmux kill-session -t "$S" 2>/dev/null || true

# 2e) First Ctrl+C during an active turn arms quit but keeps the turn running
S="e2e-ctrlc-active-$$"
new_session "$S" 80 24 "FAKE_SPEED=0.25 node tests/opentui/fakeApp.mjs; code=\$?; sleep 0.2; echo ACTIVE_CTRLC_EXIT:\$code; sleep 5"
wait_for "$S" "Welcome to OrdoDev"
wait_for "$S" "❯  ▏What can I do for you?"
tmux send-keys -t "$S" -l 'hello'
wait_for "$S" "❯  hello▏"
tmux send-keys -t "$S" Enter
wait_for "$S" "Thinking"
tmux send-keys -t "$S" C-c
wait_for "$S" "Ctrl+C again to quit"
wait_for "$S" "esc twice to interrupt"
capture "$S" "ctrlc-active-once-80x24.txt"
assert_contains "ctrlc-active-once-80x24.txt" "Ctrl+C again to quit"
assert_contains "ctrlc-active-once-80x24.txt" "esc twice to interrupt"
assert_not_contains "ctrlc-active-once-80x24.txt" "ACTIVE_CTRLC_EXIT:"
tmux send-keys -t "$S" C-c
wait_for "$S" "ACTIVE_CTRLC_EXIT:0"
tmux kill-session -t "$S" 2>/dev/null || true

# 2e2) Double Ctrl+C quits while an Arabic draft is being typed
S="e2e-ctrlc-arabic-$$"
new_session "$S" 80 24 "node tests/opentui/fakeApp.mjs; code=\$?; sleep 0.2; echo ARABIC_CTRLC_EXIT:\$code; sleep 5"
wait_for "$S" "Welcome to OrdoDev"
wait_for "$S" "❯  ▏What can I do for you?"
tmux send-keys -t "$S" -l 'مرحبا كيف الحال'
wait_for_regex "$S" 'مرحبا|ابحرم'
tmux send-keys -t "$S" C-c
wait_for "$S" "Ctrl+C again to quit"
capture "$S" "ctrlc-arabic-once-80x24.txt"
assert_contains "ctrlc-arabic-once-80x24.txt" "Ctrl+C again to quit"
assert_not_contains "ctrlc-arabic-once-80x24.txt" "ARABIC_CTRLC_EXIT:"
tmux send-keys -t "$S" C-c
wait_for "$S" "ARABIC_CTRLC_EXIT:0"
capture "$S" "ctrlc-arabic-twice-80x24.txt"
assert_contains "ctrlc-arabic-twice-80x24.txt" "ARABIC_CTRLC_EXIT:0"
tmux kill-session -t "$S" 2>/dev/null || true

# 2e3) Double Ctrl+C during streaming also works with an Arabic draft
S="e2e-ctrlc-arabic-active-$$"
new_session "$S" 80 24 "FAKE_SPEED=0.25 node tests/opentui/fakeApp.mjs; code=\$?; sleep 0.2; echo ARABIC_ACTIVE_CTRLC_EXIT:\$code; sleep 5"
wait_for "$S" "Welcome to OrdoDev"
wait_for "$S" "❯  ▏What can I do for you?"
tmux send-keys -t "$S" -l 'hello'
wait_for "$S" "❯  hello▏"
tmux send-keys -t "$S" Enter
wait_for "$S" "Thinking"
tmux send-keys -t "$S" -l 'مرحبا كيف الحال'
wait_for_regex "$S" 'مرحبا|ابحرم'
tmux send-keys -t "$S" C-c
wait_for "$S" "Ctrl+C again to quit"
wait_for "$S" "esc twice to interrupt"
capture "$S" "ctrlc-arabic-active-once-80x24.txt"
assert_contains "ctrlc-arabic-active-once-80x24.txt" "Ctrl+C again to quit"
assert_contains "ctrlc-arabic-active-once-80x24.txt" "esc twice to interrupt"
assert_not_contains "ctrlc-arabic-active-once-80x24.txt" "ARABIC_ACTIVE_CTRLC_EXIT:"
tmux send-keys -t "$S" C-c
wait_for "$S" "ARABIC_ACTIVE_CTRLC_EXIT:0"
capture "$S" "ctrlc-arabic-active-twice-80x24.txt"
assert_contains "ctrlc-arabic-active-twice-80x24.txt" "ARABIC_ACTIVE_CTRLC_EXIT:0"
tmux kill-session -t "$S" 2>/dev/null || true

# 2f) Auto-approve via env: no approval overlay, status chip, silent tool row (no trace marker)
S="e2e-auto-$$"
new_session "$S" 80 24 "ORDODEV_AUTO_APPROVE=1 node tests/opentui/fakeApp.mjs"
wait_for "$S" "Welcome to OrdoDev"
wait_for "$S" "❯  ▏What can I do for you?"
wait_for "$S" "auto-approve"
capture "$S" "auto-launch-80x24.txt"
assert_contains "auto-launch-80x24.txt" "auto-approve"
tmux send-keys -t "$S" -l 'hello'
wait_for "$S" "❯  hello▏"
tmux send-keys -t "$S" Enter
wait_for "$S" 'Run "python hello.py"' 600
capture "$S" "auto-tool-80x24.txt"
assert_contains "auto-tool-80x24.txt" 'Run "python hello.py"'
assert_not_contains "auto-tool-80x24.txt" "Auto-approved"
assert_not_contains "auto-tool-80x24.txt" "Would you like to run"
wait_for "$S" "print(greeting" 600
wait_for "$S" "? for shortcuts" 600
capture "$S" "auto-approve-80x24.txt"
assert_contains "auto-approve-80x24.txt" "auto-approve"
assert_not_contains "auto-approve-80x24.txt" "Auto-approved"
assert_contains "auto-approve-80x24.txt" "python hello.py"
assert_not_contains "auto-approve-80x24.txt" "Would you like to run"
assert_not_contains "auto-approve-80x24.txt" "┬╖"
assert_not_contains "auto-approve-80x24.txt" "╖"
assert_no_internal_tools "auto-approve-80x24.txt"
tmux send-keys -t "$S" C-q
wait_for_session_exit "$S"

# 2g) /auto slash command toggles + persists notice and chip
S="e2e-auto-toggle-$$"
new_session "$S" 80 24 "FAKE_SPEED=2 node tests/opentui/fakeApp.mjs"
wait_for "$S" "Welcome to OrdoDev"
wait_for "$S" "❯  ▏What can I do for you?"
tmux send-keys -t "$S" -l '/auto'
wait_for "$S" "/auto"
tmux send-keys -t "$S" Enter
wait_for "$S" "Auto-approve on"
wait_for "$S" "auto-approve"
capture "$S" "auto-toggle-80x24.txt"
assert_contains "auto-toggle-80x24.txt" "Auto-approve on"
assert_contains "auto-toggle-80x24.txt" "auto-approve"
tmux send-keys -t "$S" C-q
wait_for_session_exit "$S"

# 2h) Expand/collapse hidden tool output (Ctrl+O and mouse click)
S="e2e-expand-$$"
new_session "$S" 80 24 "FAKE_TOOL_PREFILL=1 node tests/opentui/fakeApp.mjs"
wait_for "$S" "lines hidden"
wait_for "$S" 'Run "python hello.py"'
capture "$S" "expand-collapsed-80x24.txt"
assert_contains "expand-collapsed-80x24.txt" "Run \"python hello.py\""
assert_contains "expand-collapsed-80x24.txt" "▸ 2 lines hidden"
assert_no_internal_tools "expand-collapsed-80x24.txt"
tmux send-keys -t "$S" C-o
wait_for "$S" "▾ hide"
wait_for "$S" "line 1"
wait_for_absent "$S" "lines hidden"
capture "$S" "expand-ctrl-o-80x24.txt"
assert_contains "expand-ctrl-o-80x24.txt" "line 1"
assert_contains "expand-ctrl-o-80x24.txt" "▾ hide"
assert_not_contains "expand-ctrl-o-80x24.txt" "lines hidden"
tmux send-keys -t "$S" C-o
wait_for "$S" "lines hidden"
wait_for_absent "$S" "▾ hide"
ROW=$(grep -n "lines hidden" "$OUT/expand-collapsed-80x24.txt" | head -1 | cut -d: -f1)
COL=7
tmux send-keys -t "$S" -l "$(printf '\033[<0;%d;%dM' "$COL" "$ROW")"
sleep 0.05
tmux send-keys -t "$S" -l "$(printf '\033[<0;%d;%dm' "$COL" "$ROW")"
wait_for "$S" "▾ hide"
wait_for "$S" "line 1"
capture "$S" "expand-clicked-80x24.txt"
assert_contains "expand-clicked-80x24.txt" "line 1"
assert_contains "expand-clicked-80x24.txt" "▾ hide"
tmux send-keys -t "$S" C-q
wait_for_session_exit "$S"

# 2i) Mouse drag selection copies text to clipboard (toast Copied N chars / Clipboard unavailable)
S="e2e-copy-$$"
new_session "$S" 80 24 "FAKE_TOOL_PREFILL=1 node tests/opentui/fakeApp.mjs"
wait_for "$S" "lines hidden"
wait_for "$S" "line 3"
ROW=$(tmux capture-pane -t "$S" -p | grep -n "line 3" | head -1 | cut -d: -f1)
if [ -z "$ROW" ]; then
  echo "FAIL: could not locate line 3 for mouse drag selection" >&2
  FAILED=1
fi
tmux send-keys -t "$S" -l "$(printf '\033[<0;8;%dM' "$ROW")"
sleep 0.05
tmux send-keys -t "$S" -l "$(printf '\033[<32;14;%dM' "$ROW")"
sleep 0.05
tmux send-keys -t "$S" -l "$(printf '\033[<0;14;%dm' "$ROW")"
wait_for_regex "$S" 'Copied [0-9]+ chars|Clipboard unavailable'
capture "$S" "copy-80x24.txt"
assert_matches "copy-80x24.txt" 'Copied [0-9]+ chars|Clipboard unavailable'
assert_contains "copy-80x24.txt" "lines hidden"
tmux send-keys -t "$S" C-q
wait_for_session_exit "$S"

# 2j) Todo panel + transcript tool row (prefilled plan, 80x24)
S="e2e-todo-$$"
new_session "$S" 80 24 "FAKE_TODO_PREFILL=1 node tests/opentui/fakeApp.mjs"
wait_for "$S" "Render live todo panel"
wait_for "$S" "Tasks"
wait_for "$S" "1/4 completed"
capture "$S" "todo-80x24.txt"
assert_contains "todo-80x24.txt" "Tasks"
assert_contains "todo-80x24.txt" "1/4 completed"
assert_contains "todo-80x24.txt" "[✓]"
assert_contains "todo-80x24.txt" "[•]"
assert_contains "todo-80x24.txt" "[ ]"
assert_contains "todo-80x24.txt" "[-]"
assert_contains "todo-80x24.txt" "Design todo schema"
assert_contains "todo-80x24.txt" "Write tests"
assert_no_internal_tools "todo-80x24.txt"
assert_not_contains "todo-80x24.txt" "todowrite"
assert_not_contains "todo-80x24.txt" "todoread"
tmux send-keys -t "$S" C-q
wait_for_session_exit "$S"

# 2k) Live todowrite update during a turn + wide 120x40 layout
S="e2e-todo-live-$$"
new_session "$S" 80 24 "FAKE_SPEED=2 node tests/opentui/fakeApp.mjs"
wait_for "$S" "Welcome to OrdoDev"
wait_for "$S" "❯  ▏What can I do for you?"
tmux send-keys -t "$S" -l 'todo'
wait_for "$S" "❯  todo▏"
tmux send-keys -t "$S" Enter
wait_for "$S" "2/4 completed"
wait_for "$S" "Write tests"
wait_for "$S" "? for shortcuts"
capture "$S" "todo-live-80x24.txt"
assert_contains "todo-live-80x24.txt" "Tasks"
assert_contains "todo-live-80x24.txt" "Write tests"
assert_contains "todo-live-80x24.txt" "2/4 completed"
assert_no_internal_tools "todo-live-80x24.txt"
assert_not_contains "todo-live-80x24.txt" "todowrite"
tmux send-keys -t "$S" C-q
wait_for_session_exit "$S"

S="e2e-todo-wide-$$"
new_session "$S" 120 40 "FAKE_TODO_PREFILL=1 node tests/opentui/fakeApp.mjs"
wait_for "$S" "Render live todo panel"
wait_for "$S" "Tasks"
wait_for "$S" "Design todo schema"
capture "$S" "todo-120x40.txt"
assert_contains "todo-120x40.txt" "Tasks"
assert_contains "todo-120x40.txt" "Design todo schema"
assert_contains "todo-120x40.txt" "[✓]"
assert_no_internal_tools "todo-120x40.txt"
tmux send-keys -t "$S" C-q
wait_for_session_exit "$S"

# 3) Palette + chat at 40x20
S="e2e-40-$$"
new_session "$S" 40 20 "node tests/opentui/fakeApp.mjs"
wait_for "$S" "Welcome to OrdoDev"
wait_for "$S" "What can I do for you?"
wait_for "$S" "? shortcuts"
wait_for "$S" "❯  ▏What can I do for you?"
tmux send-keys -t "$S" -l '/'
wait_for "$S" "Show commands and"
wait_for "$S" "/help"
capture "$S" "palette-40x20.txt"
assert_contains "palette-40x20.txt" "/help"
tmux send-keys -t "$S" Escape
wait_for_absent "$S" "Show commands and"
tmux send-keys -t "$S" BSpace
wait_for "$S" "❯  ▏What can I do for you?"
tmux send-keys -t "$S" -l 'اعمل ملف hello.py'
wait_for "$S" "hello.py"
tmux send-keys -t "$S" Enter
wait_for "$S" "$ python hello.py"
tmux send-keys -t "$S" -l 'y'
wait_for "$S" "print(greeting"
wait_for "$S" "? shortcuts"
capture "$S" "chat-40x20.txt"
assert_no_internal_tools "chat-40x20.txt"
assert_contains "chat-40x20.txt" "python"
tmux send-keys -t "$S" C-q
wait_for_session_exit "$S"

# 4) Resize 120x40 -> 40x20 and quit restores terminal
S="e2e-resize-$$"
new_session "$S" 120 40 "FAKE_PREFILL=1 node tests/opentui/fakeApp.mjs; code=\$?; sleep 0.2; echo RESTORED:\$code; sleep 5"
wait_for "$S" "What can I do for you?"
wait_for "$S" "hello.py"
wait_for "$S" "? for shortcuts"
capture "$S" "resize-120x40.txt"
assert_contains "resize-120x40.txt" "hello.py"
tmux resize-window -t "$S" -x 40 -y 20
wait_for_pane_size "$S" 40 20
wait_for "$S" "? shortcuts"
wait_for "$S" "hello.py"
capture "$S" "resize-40x20.txt"
assert_contains "resize-40x20.txt" "hello.py"
tmux resize-window -t "$S" -x 80 -y 24
wait_for_pane_size "$S" 80 24
wait_for "$S" "? for shortcuts"
wait_for_pane_change "$S" "$OUT/resize-40x20.txt"
capture "$S" "resize-80x24.txt"
assert_contains "resize-80x24.txt" "What can I do for you?"
tmux send-keys -t "$S" C-q
wait_for "$S" "RESTORED:0"
capture "$S" "after-quit.txt"
assert_contains "after-quit.txt" "RESTORED:0"
tmux kill-session -t "$S" 2>/dev/null || true

# 5) OpenTUI welcome/login screen + cancel
S="e2e-welcome-$$"
new_session "$S" 80 24 "node tests/opentui/welcomeHarness.mjs; code=\$?; sleep 0.2; echo WELCOME_EXIT:\$code; sleep 5"
wait_for "$S" "Waiting for you to approve in Telegram"
wait_for "$S" "Sign in to OrdoDev"
capture "$S" "welcome-80x24.txt"
assert_contains "welcome-80x24.txt" "https://t.me/OrdoLabsBot?start=dev_dev-e2e-1"
assert_contains "welcome-80x24.txt" "Sign in to OrdoDev"
tmux send-keys -t "$S" Escape
wait_for "$S" "WELCOME_EXIT:0"
tmux kill-session -t "$S" 2>/dev/null || true

# 6) Real `ordo` CLI boot with mock server + OpenTUI default selection: streaming chat + clean exit
S="e2e-cli-$$"
MOCK_PORT=0 node scripts/mock-server.mjs >"$OUT/mock-server.log" 2>&1 &
MOCK_PID=$!
wait_for_file "$OUT/mock-server.log" "listening on http://127.0.0.1:"
PORT="$(grep -oE '127\.0\.0\.1:[0-9]+' "$OUT/mock-server.log" | head -1 | cut -d: -f2)"
if [ -z "$PORT" ]; then
  echo "FAIL: mock server did not report its port" >&2
  FAILED=1
fi
HOME_DIR=$(mktemp -d /tmp/ordodev-opentui-cli-XXXXXX)
CLEANUP_DIRS+=("$HOME_DIR")
new_session "$S" 80 24 "CI=false ORDODEV_DEBUG=1 ORDODEV_TOKEN=mock-token-123 ORDODEV_HOME='$HOME_DIR' ORDODEV_API_BASE='http://127.0.0.1:$PORT' ORDODEV_NO_DAEMON=1 node dist/main.js 2>'$OUT/cli-stderr.log'; code=\$?; sleep 0.2; echo CLI_EXIT:\$code; sleep 5"
wait_for "$S" "Welcome to OrdoDev" 600
wait_for "$S" "❯  ▏What can I do for you?"
tmux send-keys -t "$S" -l 'hi'
wait_for "$S" "❯  hi▏"
tmux send-keys -t "$S" Enter
wait_for "$S" "Hello from the Ordo mock server!" 600
wait_for "$S" "? for shortcuts" 600
capture "$S" "chat-cli-80x24.txt"
assert_contains "chat-cli-80x24.txt" "Hello from the Ordo mock server!"
tmux send-keys -t "$S" C-q
wait_for "$S" "CLI_EXIT:0" 600
capture "$S" "after-cli-exit.txt"
assert_not_contains "after-cli-exit.txt" "ExperimentalWarning: FFI"
tmux kill-session -t "$S" 2>/dev/null || true
rm -rf "$HOME_DIR"
kill "$MOCK_PID" 2>/dev/null || true
wait "$MOCK_PID" 2>/dev/null || true
MOCK_PID=""

# 7) Real `ordo` signed-out welcome screen in OpenTUI (pending mock; cancel with Esc)
S="e2e-cli-welcome-$$"
PORT=0 node tests/opentui/pendingServer.mjs >"$OUT/pending-server.log" 2>&1 &
MOCK_PID=$!
wait_for_file "$OUT/pending-server.log" "pending mock"
PORT2="$(grep -oE 'pending mock [0-9]+' "$OUT/pending-server.log" | head -1 | awk '{print $3}')"
if [ -z "$PORT2" ]; then
  echo "FAIL: pending mock server did not report its port" >&2
  FAILED=1
fi
HOME_DIR2=$(mktemp -d /tmp/ordodev-opentui-welcome-XXXXXX)
CLEANUP_DIRS+=("$HOME_DIR2")
new_session "$S" 80 24 "CI=false ORDODEV_TOKEN=invalid ORDODEV_HOME='$HOME_DIR2' ORDODEV_API_BASE='http://127.0.0.1:$PORT2' ORDODEV_NO_DAEMON=1 node dist/main.js; code=\$?; sleep 0.2; echo CLI_EXIT:\$code; sleep 5"
wait_for "$S" "Waiting for you to approve in Telegram" 600
wait_for "$S" "Sign in to OrdoDev"
capture "$S" "welcome-cli-80x24.txt"
assert_contains "welcome-cli-80x24.txt" "https://t.me/OrdoLabsBot?start=dev_e2e-pending"
assert_contains "welcome-cli-80x24.txt" "Sign in to OrdoDev"
tmux send-keys -t "$S" Escape
wait_for "$S" "CLI_EXIT:0" 600
tmux kill-session -t "$S" 2>/dev/null || true
rm -rf "$HOME_DIR2"
kill "$MOCK_PID" 2>/dev/null || true
wait "$MOCK_PID" 2>/dev/null || true
MOCK_PID=""

if [ -f "$OUT/probe.jsonl" ]; then
  if ! grep -q '"event":"first-frame"' "$OUT/probe.jsonl"; then
    echo "FAIL: probe missing first-frame" >&2
    FAILED=1
  fi
  if ! grep -q '"event":"destroy"' "$OUT/probe.jsonl"; then
    echo "FAIL: probe missing destroy" >&2
    FAILED=1
  fi
fi

if [ "$FAILED" -ne 0 ]; then
  echo "OpenTUI e2e FAILED (frames in $OUT)" >&2
  exit 1
fi
echo "OpenTUI e2e passed (frames in $OUT)"
