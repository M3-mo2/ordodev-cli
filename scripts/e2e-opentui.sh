#!/usr/bin/env bash
# PTY/tmux e2e for the real OpenTUI app (deterministic fake controller; no network).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${CAPTURE_DIR:-$(mktemp -d /tmp/ordodev-opentui-e2e-XXXXXX)}"
mkdir -p "$OUT"
FAKEBIN="$OUT/fakebin"
mkdir -p "$FAKEBIN"
cat > "$FAKEBIN/wl-copy" <<'SH'
#!/bin/sh
cat > "$ORDODEV_FAKE_CLIP"
SH
chmod +x "$FAKEBIN/wl-copy"
SESSIONS=()
FAILED=0
MOCK_PID=""

cleanup() {
  for session in "${SESSIONS[@]}"; do
    tmux kill-session -t "$session" 2>/dev/null || true
  done
  if [ -n "$MOCK_PID" ]; then kill "$MOCK_PID" 2>/dev/null || true; fi
}
trap cleanup EXIT

if ! command -v tmux >/dev/null 2>&1; then
  echo "SKIP: tmux not available" >&2
  exit 2
fi

if [ ! -f "$ROOT/dist/opentui/app.mjs" ]; then
  (cd "$ROOT" && node scripts/build-opentui.mjs >/dev/null)
fi

new_session() {
  local name="$1" cols="$2" rows="$3" cmd="$4"
  SESSIONS+=("$name")
  tmux new-session -d -s "$name" -x "$cols" -y "$rows" "cd '$ROOT' && $cmd"
}

wait_for() {
  local name="$1" needle="$2" tries="${3:-200}"
  for _ in $(seq 1 "$tries"); do
    if tmux capture-pane -t "$name" -p 2>/dev/null | grep -q -F -- "$needle"; then
      return 0
    fi
    sleep 0.05
  done
  echo "FAIL: timeout waiting for '$needle' in $name" >&2
  tmux capture-pane -t "$name" -p >&2 || true
  FAILED=1
  return 1
}

wait_for_absent() {
  local name="$1" needle="$2" tries="${3:-200}"
  for _ in $(seq 1 "$tries"); do
    if ! tmux capture-pane -t "$name" -p 2>/dev/null | grep -q -F -- "$needle"; then
      return 0
    fi
    sleep 0.05
  done
  echo "FAIL: timeout waiting for '$needle' to disappear in $name" >&2
  tmux capture-pane -t "$name" -p >&2 || true
  FAILED=1
  return 1
}

wait_ready() {
  local name="$1"
  wait_for "$name" "Welcome to OrdoDev"
  wait_for "$name" "What can I do for you?"
  wait_for "$name" "? for shortcuts"
}

wait_for_file() {
  local file="$1" tries="${2:-120}"
  for _ in $(seq 1 "$tries"); do
    if [ -s "$file" ]; then
      return 0
    fi
    sleep 0.05
  done
  echo "FAIL: timeout waiting for clipboard file $file" >&2
  FAILED=1
  return 1
}

row_of() {
  local name="$1" needle="$2" occurrence="${3:-1}"
  tmux capture-pane -t "$name" -p | grep -n -F -- "$needle" | sed -n "${occurrence}p" | cut -d: -f1
}

col_of_ascii() {
  local name="$1" row="$2" needle="$3"
  tmux capture-pane -t "$name" -p | sed -n "${row}p" | python3 -c 'import sys; line=sys.stdin.read().rstrip("\n"); needle=sys.argv[1]; i=line.find(needle); print(i+1 if i>=0 else -1)' "$needle"
}

mouse_click() {
  local name="$1" col="$2" row="$3"
  tmux send-keys -t "$name" -l "$(printf '\033[<0;%d;%dM' "$col" "$row")"
  sleep 0.05
  tmux send-keys -t "$name" -l "$(printf '\033[<0;%d;%dm' "$col" "$row")"
}

mouse_drag() {
  local name="$1" c1="$2" r1="$3" c2="$4" r2="$5"
  tmux send-keys -t "$name" -l "$(printf '\033[<0;%d;%dM' "$c1" "$r1")"
  sleep 0.05
  tmux send-keys -t "$name" -l "$(printf '\033[<32;%d;%dM' "$c2" "$r2")"
  sleep 0.05
  tmux send-keys -t "$name" -l "$(printf '\033[<0;%d;%dm' "$c2" "$r2")"
}

write_expected_rows() {
  local name="$1" out="$2" row1="$3" row2="${4:-$3}"
  local frame="$OUT/frame-expected-source.txt"
  tmux capture-pane -t "$name" -p > "$frame"
  python3 -c 'import sys
lines = open(sys.argv[1], encoding="utf-8").read().split("\n")
r1, r2 = int(sys.argv[2]), int(sys.argv[3])
parts = []
for row in range(r1, r2 + 1):
    line = lines[row - 1] if row - 1 < len(lines) else ""
    parts.append(line[1:].rstrip())
sys.stdout.write("\n".join(parts))' "$frame" "$row1" "$row2" > "$out"
}

assert_clip_equals() {
  local file="$1" expected="$2"
  local expected_file="$OUT/clip-expected.txt"
  printf '%s' "$expected" > "$expected_file"
  if ! cmp -s "$file" "$expected_file"; then
    echo "FAIL: clipboard payload mismatch" >&2
    echo "expected: $(cat "$expected_file" | od -An -tx1 | tr -d '\n')" >&2
    echo "actual:   $(cat "$file" | od -An -tx1 | tr -d '\n')" >&2
    FAILED=1
  fi
}

assert_clip_file_equals() {
  local file="$1" expected_file="$2"
  if ! cmp -s "$file" "$expected_file"; then
    echo "FAIL: clipboard payload mismatch with expected frame rows" >&2
    cat "$expected_file" >&2
    echo '--- actual ---' >&2
    cat "$file" >&2
    FAILED=1
  fi
}

wait_toast_gone() {
  local name="$1"
  wait_for "$name" "Copied to clipboard" 80
  wait_for_absent "$name" "Copied to clipboard" 140
}

assert_no_clip() {
  local file="$1" label="$2"
  if [ -s "$file" ]; then
    echo "FAIL: non-selectable $label produced clipboard payload" >&2
    cat "$file" >&2
    FAILED=1
  fi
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
sleep 0.15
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
sleep 0.1
capture "$S" "palette-80x24.txt"
capture_ansi "$S" "palette-80x24.ans"
assert_contains "palette-80x24.txt" "/sessions"
assert_contains "palette-80x24.txt" "/usage"
assert_not_contains "palette-80x24.txt" "/context"
assert_not_contains "palette-80x24.txt" "▏"
tmux send-keys -t "$S" Escape
sleep 0.1
tmux send-keys -t "$S" BSpace
sleep 0.1
tmux send-keys -t "$S" -l 'hello @src'
wait_for "$S" "@src/"
sleep 0.1
capture "$S" "mention-80x24.txt"
assert_contains "mention-80x24.txt" "@src/"
tmux send-keys -t "$S" C-q
sleep 0.2

# 1b) Launch frames at 120x40 and 40x20 (full robot + compact robot, attached compact footer)
S="e2e-launch120-$$"
new_session "$S" 120 40 "ORDODEV_NO_ANIMATION=1 node tests/opentui/fakeApp.mjs"
wait_for "$S" "Welcome to OrdoDev"
sleep 0.15
capture "$S" "launch-120x40.txt"
assert_contains "launch-120x40.txt" "What can I do for you?"
assert_contains "launch-120x40.txt" "Welcome to OrdoDev"
tmux send-keys -t "$S" -l '/'
wait_for "$S" "Show commands and keybindings"
sleep 0.1
capture "$S" "palette-120x40.txt"
assert_contains "palette-120x40.txt" "/usage"
tmux send-keys -t "$S" Escape
sleep 0.1
tmux send-keys -t "$S" BSpace
sleep 0.1
tmux resize-window -t "$S" -x 80 -y 24
sleep 0.5
capture "$S" "launch-resized-80x24.txt"
assert_contains "launch-resized-80x24.txt" "What can I do for you?"
assert_contains "launch-resized-80x24.txt" "? for shortcuts"
tmux send-keys -t "$S" C-q
sleep 0.1
tmux kill-session -t "$S" 2>/dev/null || true

S="e2e-launch40-$$"
new_session "$S" 40 20 "ORDODEV_NO_ANIMATION=1 node tests/opentui/fakeApp.mjs"
wait_for "$S" "Welcome to OrdoDev"
sleep 0.15
capture "$S" "launch-40x20.txt"
assert_contains "launch-40x20.txt" "What can I do for you?"
assert_contains "launch-40x20.txt" "? shortcuts"
tmux send-keys -t "$S" C-q
sleep 0.1
tmux kill-session -t "$S" 2>/dev/null || true

# 1c) Prompt glyph, line caret (LTR + RTL Arabic draft) at 80x24
S="e2e-caret-$$"
new_session "$S" 80 24 "ORDODEV_NO_ANIMATION=1 node tests/opentui/fakeApp.mjs"
wait_for "$S" "Welcome to OrdoDev"
tmux send-keys -t "$S" -l 'hello'
wait_for "$S" "hello"
sleep 0.1
capture "$S" "cursor-80x24.txt"
assert_contains "cursor-80x24.txt" "❯  hello▏"
tmux send-keys -t "$S" Left Left
sleep 0.1
capture "$S" "cursor-moved-80x24.txt"
assert_contains "cursor-moved-80x24.txt" "❯  hel▏lo"
tmux send-keys -t "$S" End
tmux send-keys -t "$S" BSpace BSpace BSpace BSpace BSpace
sleep 0.1
tmux send-keys -t "$S" -l 'ده شمال'
wait_for "$S" "لامش هد"
sleep 0.1
capture "$S" "arabic-draft-80x24.txt"
assert_contains "arabic-draft-80x24.txt" "▏لامش هد"
tmux send-keys -t "$S" C-q
sleep 0.2

# 1d) Palette anchored above the input in an active conversation at 80x24
S="e2e-palette-active-$$"
new_session "$S" 80 24 "FAKE_PREFILL=1 ORDODEV_NO_ANIMATION=1 node tests/opentui/fakeApp.mjs"
wait_for "$S" "hello.py"
tmux send-keys -t "$S" -l '/'
wait_for "$S" "Show commands and keybindings"
sleep 0.1
capture "$S" "palette-active-80x24.txt"
assert_contains "palette-active-80x24.txt" "/usage"
assert_contains "palette-active-80x24.txt" "Ordo · …"
tmux send-keys -t "$S" Escape
sleep 0.1
tmux send-keys -t "$S" BSpace
sleep 0.1
tmux send-keys -t "$S" C-q
sleep 0.2

# 2) Arabic chat + tools + approval + final table/code at 80x24
S="e2e-chat-$$"
new_session "$S" 80 24 "PATH='$FAKEBIN':\$PATH ORDODEV_FAKE_CLIP='$OUT/clip-approval.txt' ORDODEV_OPENTUI_PROBE='$OUT/probe.jsonl' node tests/opentui/fakeApp.mjs"
wait_for "$S" "Welcome to OrdoDev"
tmux send-keys -t "$S" -l 'اعمل ملف hello.py واشرح النتيجة'
sleep 0.15
tmux send-keys -t "$S" Enter
wait_for "$S" "Thinking"
capture "$S" "chat-reasoning-80x24.txt"
wait_for "$S" "$ python hello.py"
sleep 0.1
capture "$S" "approval-80x24.txt"
assert_contains "approval-80x24.txt" "python hello.py"
assert_contains "approval-80x24.txt" "Yes, proceed (y)"
assert_contains "approval-80x24.txt" "Write hello.py"
rm -f "$OUT/clip-approval.txt"
APPROVAL_ROW=$(row_of "$S" "Yes, proceed (y)")
mouse_drag "$S" 4 "$APPROVAL_ROW" 20 "$APPROVAL_ROW"
sleep 0.2
assert_no_clip "$OUT/clip-approval.txt" "approval overlay button"
tmux send-keys -t "$S" -l 'y'
wait_for "$S" "print(greeting"
wait_for "$S" "? for shortcuts"
sleep 0.15
capture "$S" "chat-80x24.txt"
assert_no_internal_tools "approval-80x24.txt"
assert_no_internal_tools "chat-80x24.txt"
assert_contains "chat-80x24.txt" "┌"
assert_contains "chat-80x24.txt" "python"
assert_contains "chat-80x24.txt" "hello.py"
tmux send-keys -t "$S" C-q
sleep 0.6

# 2b) Local command output is transient: /usage clears when the next AI message is sent
S="e2e-usage-$$"
new_session "$S" 80 24 "node tests/opentui/fakeApp.mjs"
wait_for "$S" "Welcome to OrdoDev"
tmux send-keys -t "$S" -l '/usage'
sleep 0.15
tmux send-keys -t "$S" Enter
wait_for "$S" "Usage"
wait_for "$S" "Balance   18.50"
sleep 0.15
capture "$S" "usage-80x24.txt"
assert_contains "usage-80x24.txt" "Usage"
assert_contains "usage-80x24.txt" "Balance   18.50 cr"
tmux send-keys -t "$S" -l 'hello'
wait_for_absent "$S" "What can I do for you?"
tmux send-keys -t "$S" Enter
wait_for_absent "$S" "Usage"
wait_for "$S" "hello"
capture "$S" "after-usage-80x24.txt"
assert_contains "after-usage-80x24.txt" "hello"
assert_not_contains "after-usage-80x24.txt" "Usage"
assert_not_contains "after-usage-80x24.txt" "Balance   18.50"
assert_not_contains "after-usage-80x24.txt" "Session   1200"
tmux send-keys -t "$S" C-q
sleep 0.4

# 2c) Idle Esc is arm-only: single Esc shows hint, double Esc quits, expired window re-arms
S="e2e-esc-$$"
new_session "$S" 80 24 "node tests/opentui/fakeApp.mjs; code=\$?; sleep 0.2; echo ESC_EXIT:\$code; sleep 5"
wait_ready "$S"
tmux send-keys -t "$S" Escape
wait_for "$S" "esc again to quit"
capture "$S" "esc-once-80x24.txt"
assert_contains "esc-once-80x24.txt" "esc again to quit"
assert_not_contains "esc-once-80x24.txt" "ESC_EXIT:"
wait_for_absent "$S" "esc again to quit" 120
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
wait_ready "$S"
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
wait_ready "$S"
tmux send-keys -t "$S" -l 'hello'
wait_for_absent "$S" "What can I do for you?"
tmux send-keys -t "$S" Enter
wait_for "$S" "Thinking"
tmux send-keys -t "$S" C-c
wait_for "$S" "Ctrl+C again to quit"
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
wait_ready "$S"
tmux send-keys -t "$S" -l 'مرحبا كيف الحال'
wait_for_absent "$S" "What can I do for you?"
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
wait_ready "$S"
tmux send-keys -t "$S" -l 'hello'
wait_for_absent "$S" "What can I do for you?"
tmux send-keys -t "$S" Enter
wait_for "$S" "Thinking"
tmux send-keys -t "$S" -l 'مرحبا كيف الحال'
wait_for_absent "$S" "What can I do for you?"
tmux send-keys -t "$S" C-c
wait_for "$S" "Ctrl+C again to quit"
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
sleep 0.15
capture "$S" "auto-launch-80x24.txt"
assert_contains "auto-launch-80x24.txt" "auto-approve"
tmux send-keys -t "$S" -l 'hello'
sleep 0.15
tmux send-keys -t "$S" Enter
wait_for "$S" 'Run "python hello.py"' 400
sleep 0.05
capture "$S" "auto-tool-80x24.txt"
assert_contains "auto-tool-80x24.txt" 'Run "python hello.py"'
assert_not_contains "auto-tool-80x24.txt" "Auto-approved"
assert_not_contains "auto-tool-80x24.txt" "Would you like to run"
wait_for "$S" "print(greeting" 400
wait_for "$S" "? for shortcuts" 400
sleep 0.15
capture "$S" "auto-approve-80x24.txt"
assert_contains "auto-approve-80x24.txt" "auto-approve"
assert_not_contains "auto-approve-80x24.txt" "Auto-approved"
assert_contains "auto-approve-80x24.txt" "python hello.py"
assert_not_contains "auto-approve-80x24.txt" "Would you like to run"
assert_not_contains "auto-approve-80x24.txt" "┬╖"
assert_not_contains "auto-approve-80x24.txt" "╖"
assert_no_internal_tools "auto-approve-80x24.txt"
tmux send-keys -t "$S" C-q
sleep 0.2

# 2g) /auto slash command toggles + persists notice and chip
S="e2e-auto-toggle-$$"
new_session "$S" 80 24 "FAKE_SPEED=2 node tests/opentui/fakeApp.mjs"
wait_for "$S" "Welcome to OrdoDev"
tmux send-keys -t "$S" -l '/auto'
sleep 0.15
tmux send-keys -t "$S" Enter
wait_for "$S" "Auto-approve on"
sleep 0.15
capture "$S" "auto-toggle-80x24.txt"
assert_contains "auto-toggle-80x24.txt" "Auto-approve on"
assert_contains "auto-toggle-80x24.txt" "auto-approve"
tmux send-keys -t "$S" C-q
sleep 0.2

# 2h) Expand/collapse hidden tool output (Ctrl+O and mouse click)
S="e2e-expand-$$"
new_session "$S" 80 24 "FAKE_TOOL_PREFILL=1 node tests/opentui/fakeApp.mjs"
wait_for "$S" "lines hidden"
sleep 0.15
capture "$S" "expand-collapsed-80x24.txt"
assert_contains "expand-collapsed-80x24.txt" "Run \"python hello.py\""
assert_contains "expand-collapsed-80x24.txt" "▸ 2 lines hidden"
assert_no_internal_tools "expand-collapsed-80x24.txt"
tmux send-keys -t "$S" C-o
wait_for "$S" "▾ hide"
wait_for "$S" "line 1"
sleep 0.15
capture "$S" "expand-ctrl-o-80x24.txt"
assert_contains "expand-ctrl-o-80x24.txt" "line 1"
assert_contains "expand-ctrl-o-80x24.txt" "▾ hide"
assert_not_contains "expand-ctrl-o-80x24.txt" "lines hidden"
tmux send-keys -t "$S" C-o
wait_for "$S" "lines hidden"
sleep 0.15
ROW=$(grep -n "lines hidden" "$OUT/expand-collapsed-80x24.txt" | head -1 | cut -d: -f1)
COL=7
tmux send-keys -t "$S" -l "$(printf '\033[<0;%d;%dM' "$COL" "$ROW")"
sleep 0.05
tmux send-keys -t "$S" -l "$(printf '\033[<0;%d;%dm' "$COL" "$ROW")"
wait_for "$S" "▾ hide"
sleep 0.15
capture "$S" "expand-clicked-80x24.txt"
assert_contains "expand-clicked-80x24.txt" "line 1"
assert_contains "expand-clicked-80x24.txt" "▾ hide"
tmux send-keys -t "$S" C-q
sleep 0.2


# 2i) Mouse drag selection copies text to clipboard (toast Copied N chars / Clipboard unavailable)
S="e2e-copy-$$"
new_session "$S" 80 24 "FAKE_TOOL_PREFILL=1 node tests/opentui/fakeApp.mjs"
wait_for "$S" "lines hidden"
sleep 0.15
ROW=$(tmux capture-pane -t "$S" -p | grep -n "line 3" | head -1 | cut -d: -f1)
tmux send-keys -t "$S" -l "$(printf '\033[<0;8;%dM' "$ROW")"
sleep 0.05
tmux send-keys -t "$S" -l "$(printf '\033[<32;14;%dM' "$ROW")"
sleep 0.05
tmux send-keys -t "$S" -l "$(printf '\033[<0;14;%dm' "$ROW")"
wait_for "$S" "Copied to clipboard"
capture "$S" "copy-80x24.txt"
assert_matches "copy-80x24.txt" 'Copied to clipboard|Unable to copy selection'
assert_contains "copy-80x24.txt" "lines hidden"
tmux send-keys -t "$S" C-q
sleep 0.2

# 2l) Cline-style mouse selection model: content vs chrome, exact payload, trigger, clear, scroll, resize, streaming
S="e2e-select-$$"
CLIP="$OUT/clip-select.txt"
rm -f "$CLIP"
new_session "$S" 100 40 "PATH='$FAKEBIN':\$PATH ORDODEV_FAKE_CLIP='$CLIP' FAKE_SELECTION_PREFILL=1 node tests/opentui/fakeApp.mjs"
wait_for "$S" "SELECT_CODE_VALUE"
wait_for "$S" "What can I do for you?"
wait_for "$S" "? for shortcuts"
sleep 0.1
capture "$S" "selection-prefill-100x40.txt"
assert_contains "selection-prefill-100x40.txt" "SELECT_WRAP"
assert_contains "selection-prefill-100x40.txt" "SELECT_ARABIC"
CODE_ROW=$(row_of "$S" "SELECT_CODE_VALUE")
CODE_COL=$(col_of_ascii "$S" "$CODE_ROW" "SELECT_CODE_VALUE")
[ -n "$CODE_ROW" ] && [ "$CODE_COL" -gt 0 ]
# empty/single click selection: no copy and no crash
mouse_click "$S" 10 "$CODE_ROW"
sleep 0.2
assert_no_clip "$CLIP" "single click"
capture "$S" "selection-single-click-100x40.txt"
assert_contains "selection-single-click-100x40.txt" "SELECT_CODE_VALUE"
assert_not_contains "selection-single-click-100x40.txt" "Copied to clipboard"
# baseline ANSI for the code row
tmux capture-pane -t "$S" -e -p | sed -n "${CODE_ROW}p" > "$OUT/selection-code-baseline.ans"
# drag select exact ASCII substring: no copy until mouse-up, inverted-cell highlight, exact payload
rm -f "$CLIP"
tmux send-keys -t "$S" -l "$(printf '\033[<0;%d;%dM' "$CODE_COL" "$CODE_ROW")"
sleep 0.05
tmux send-keys -t "$S" -l "$(printf '\033[<32;%d;%dM' "$((CODE_COL + 16))" "$CODE_ROW")"
sleep 0.1
assert_no_clip "$CLIP" "mid-drag (copy must be on mouse-up)"
tmux capture-pane -t "$S" -e -p | sed -n "${CODE_ROW}p" > "$OUT/selection-highlight.ans"
assert_matches "selection-highlight.ans" '48;2;'
tmux send-keys -t "$S" -l "$(printf '\033[<0;%d;%dm' "$((CODE_COL + 16))" "$CODE_ROW")"
wait_for_file "$CLIP"
assert_clip_equals "$CLIP" "SELECT_CODE_VALUE"
assert_contains "selection-highlight.ans" "SELECT_CODE_VALUE"
# click elsewhere clears the selection highlight and does not copy again
rm -f "$CLIP"
FOOTER_ROW=$(row_of "$S" "Ordo ·")
mouse_click "$S" 8 "$FOOTER_ROW"
sleep 0.2
assert_no_clip "$CLIP" "click elsewhere"
tmux capture-pane -t "$S" -e -p | sed -n "${CODE_ROW}p" > "$OUT/selection-after-click.ans"
if ! cmp -s "$OUT/selection-code-baseline.ans" "$OUT/selection-after-click.ans"; then
  echo "FAIL: selection highlight was not cleared by clicking elsewhere" >&2
  FAILED=1
fi
# drag across wrapped visual rows: exact multi-line payload (no trailing newline)
WRAP_ROW1=$(row_of "$S" "SELECT_WRAP")
WRAP_ROW2=$(row_of "$S" "END_WRAP")
[ "$WRAP_ROW2" -eq "$((WRAP_ROW1 + 1))" ]
rm -f "$CLIP"
write_expected_rows "$S" "$OUT/selection-wrap-expected.txt" "$WRAP_ROW1" "$WRAP_ROW2"
mouse_drag "$S" 2 "$WRAP_ROW1" 99 "$WRAP_ROW2"
wait_for_file "$CLIP"
assert_clip_file_equals "$CLIP" "$OUT/selection-wrap-expected.txt"
assert_matches "selection-wrap-expected.txt" 'SELECT_WRAP'
assert_matches "selection-wrap-expected.txt" 'END_WRAP'
# Esc clears the selection highlight
tmux send-keys -t "$S" Escape
wait_for "$S" "esc again to quit"
sleep 0.1
tmux capture-pane -t "$S" -e -p | sed -n "${CODE_ROW}p" > "$OUT/selection-after-esc.ans"
if ! cmp -s "$OUT/selection-code-baseline.ans" "$OUT/selection-after-esc.ans"; then
  echo "FAIL: selection highlight was not cleared by Esc" >&2
  FAILED=1
fi
wait_for_absent "$S" "esc again to quit" 100
# chrome is NOT selectable: code border, input rule/prompt, footer, palette
rm -f "$CLIP"
CODE_TOP_ROW=$(row_of "$S" "╭─ ts")
mouse_drag "$S" 2 "$CODE_TOP_ROW" 40 "$CODE_TOP_ROW"
sleep 0.15
assert_no_clip "$CLIP" "code border rule"
INPUT_ROW=$(row_of "$S" "What can I do for you?")
mouse_drag "$S" 5 "$INPUT_ROW" 40 "$INPUT_ROW"
sleep 0.15
assert_no_clip "$CLIP" "input prompt/placeholder"
RULE_ROW=$((INPUT_ROW - 1))
mouse_drag "$S" 2 "$RULE_ROW" 40 "$RULE_ROW"
sleep 0.15
assert_no_clip "$CLIP" "input border rule"
FOOTER_ROW=$(row_of "$S" "Ordo ·")
mouse_drag "$S" 2 "$FOOTER_ROW" 40 "$FOOTER_ROW"
sleep 0.15
assert_no_clip "$CLIP" "footer/status"
tmux send-keys -t "$S" -l '/'
wait_for "$S" "Show commands and keybindings"
PALETTE_ROW=$(row_of "$S" "/usage")
mouse_drag "$S" 4 "$PALETTE_ROW" 40 "$PALETTE_ROW"
sleep 0.15
assert_no_clip "$CLIP" "slash palette"
tmux send-keys -t "$S" Escape
sleep 0.1
tmux send-keys -t "$S" BSpace
wait_for "$S" "What can I do for you?"
# new output clears an active selection (local command appends an entry)
rm -f "$CLIP"
write_expected_rows "$S" "$OUT/selection-code-expected.txt" "$CODE_ROW"
CODE_COL=$(col_of_ascii "$S" "$CODE_ROW" "SELECT_CODE_VALUE")
mouse_drag "$S" "$CODE_COL" "$CODE_ROW" "$((CODE_COL + 16))" "$CODE_ROW"
wait_for_file "$CLIP"
assert_clip_equals "$CLIP" "SELECT_CODE_VALUE"
rm -f "$CLIP"
tmux send-keys -t "$S" -l '/usage'
wait_for "$S" "Show current balance"
tmux send-keys -t "$S" Enter
wait_for "$S" "Usage"
sleep 0.2
tmux capture-pane -t "$S" -e -p | sed -n "${CODE_ROW}p" > "$OUT/selection-after-new-output.ans"
if ! cmp -s "$OUT/selection-code-baseline.ans" "$OUT/selection-after-new-output.ans"; then
  echo "FAIL: selection highlight was not cleared by new output" >&2
  FAILED=1
fi
assert_no_clip "$CLIP" "new output clear"
tmux send-keys -t "$S" C-q
sleep 0.2

# 2m) Arabic + emoji exact Unicode selection payload (full visible line, no truncation)
S="e2e-select-arabic-$$"
CLIP="$OUT/clip-arabic.txt"
rm -f "$CLIP"
new_session "$S" 100 40 "PATH='$FAKEBIN':\$PATH ORDODEV_FAKE_CLIP='$CLIP' FAKE_SELECTION_PREFILL=1 node tests/opentui/fakeApp.mjs"
wait_for "$S" "SELECT_ARABIC"
sleep 0.15
ARABIC_ROW=$(row_of "$S" "SELECT_ARABIC")
write_expected_rows "$S" "$OUT/selection-arabic-expected.txt" "$ARABIC_ROW"
mouse_drag "$S" 2 "$ARABIC_ROW" 99 "$ARABIC_ROW"
wait_for_file "$CLIP"
assert_clip_file_equals "$CLIP" "$OUT/selection-arabic-expected.txt"
assert_contains "selection-arabic-expected.txt" "SELECT_ARABIC"
assert_matches "selection-arabic-expected.txt" '✅'
if ! grep -q 'عرب' "$OUT/selection-arabic-expected.txt"; then
  # Shaped Arabic presentation forms are still Arabic glyphs; just assert non-ASCII content survived.
  python3 -c 'import sys; data=open(sys.argv[1],encoding="utf-8").read(); assert any(ord(c) > 127 for c in data)' "$OUT/selection-arabic-expected.txt"
fi
tmux send-keys -t "$S" C-q
sleep 0.2

# 2n) Scroll offset mapping: select text after scrolling up to the top of a long transcript
S="e2e-select-scroll-$$"
CLIP="$OUT/clip-scroll.txt"
rm -f "$CLIP"
new_session "$S" 80 24 "PATH='$FAKEBIN':\$PATH ORDODEV_FAKE_CLIP='$CLIP' FAKE_SELECTION_SCROLL=1 node tests/opentui/fakeApp.mjs"
wait_for "$S" "SELECT_SCROLL_TAIL"
sleep 0.1
TAIL_ROW=$(row_of "$S" "SELECT_SCROLL_TAIL")
TAIL_COL=$(col_of_ascii "$S" "$TAIL_ROW" "SELECT_SCROLL_TAIL")
mouse_drag "$S" "$TAIL_COL" "$TAIL_ROW" "$((TAIL_COL + 17))" "$TAIL_ROW"
wait_for_file "$CLIP"
assert_clip_equals "$CLIP" "SELECT_SCROLL_TAIL"
tmux send-keys -t "$S" Home
wait_for "$S" "SCROLL_LINE_01"
sleep 0.1
rm -f "$CLIP"
TOP_ROW=$(row_of "$S" "SCROLL_LINE_01")
TOP_COL=$(col_of_ascii "$S" "$TOP_ROW" "SCROLL_LINE_01")
mouse_drag "$S" "$TOP_COL" "$TOP_ROW" "$((TOP_COL + 13))" "$TOP_ROW"
wait_for_file "$CLIP"
assert_clip_equals "$CLIP" "SCROLL_LINE_01"
capture "$S" "selection-scrolled-80x24.txt"
assert_contains "selection-scrolled-80x24.txt" "SCROLL_LINE_01"
tmux send-keys -t "$S" C-q
sleep 0.2

# 2o) Resize mapping: wrapped rows and exact payload after resize 80x24 -> 50x20
S="e2e-select-resize-$$"
CLIP="$OUT/clip-resize.txt"
rm -f "$CLIP"
new_session "$S" 80 24 "PATH='$FAKEBIN':\$PATH ORDODEV_FAKE_CLIP='$CLIP' FAKE_SELECTION_PREFILL=1 node tests/opentui/fakeApp.mjs"
wait_for "$S" "SELECT_CODE_VALUE"
sleep 0.15
tmux resize-window -t "$S" -x 50 -y 20
wait_for "$S" "? shortcuts"
wait_for "$S" "SELECT_CODE_VALUE"
sleep 0.15
RESIZE_CODE_ROW=$(row_of "$S" "SELECT_CODE_VALUE")
RESIZE_CODE_COL=$(col_of_ascii "$S" "$RESIZE_CODE_ROW" "SELECT_CODE_VALUE")
rm -f "$CLIP"
mouse_drag "$S" "$RESIZE_CODE_COL" "$RESIZE_CODE_ROW" "$((RESIZE_CODE_COL + 16))" "$RESIZE_CODE_ROW"
wait_for_file "$CLIP"
assert_clip_equals "$CLIP" "SELECT_CODE_VALUE"
wait_toast_gone "$S"
RESIZE_WRAP1=$(row_of "$S" "SELECT_WRAP")
RESIZE_WRAP2=$(row_of "$S" "END_WRAP")
rm -f "$CLIP"
write_expected_rows "$S" "$OUT/selection-resize-wrap-expected.txt" "$RESIZE_WRAP1" "$RESIZE_WRAP2"
mouse_drag "$S" 2 "$RESIZE_WRAP1" 49 "$RESIZE_WRAP2"
wait_for_file "$CLIP"
assert_clip_file_equals "$CLIP" "$OUT/selection-resize-wrap-expected.txt"
assert_matches "selection-resize-wrap-expected.txt" 'SELECT_WRAP'
assert_matches "selection-resize-wrap-expected.txt" 'END_WRAP'
tmux send-keys -t "$S" C-q
sleep 0.2

# 2p) Clamp at edges: dragging past the terminal edge clamps cleanly and excludes chrome
S="e2e-select-clamp-$$"
CLIP="$OUT/clip-clamp.txt"
rm -f "$CLIP"
new_session "$S" 100 40 "PATH='$FAKEBIN':\$PATH ORDODEV_FAKE_CLIP='$CLIP' FAKE_SELECTION_PREFILL=1 node tests/opentui/fakeApp.mjs"
wait_for "$S" "SELECT_CODE_VALUE"
sleep 0.15
CLAMP_ROW=$(row_of "$S" "SELECT_CODE_VALUE")
CLAMP_COL=$(col_of_ascii "$S" "$CLAMP_ROW" "SELECT_CODE_VALUE")
write_expected_rows "$S" "$OUT/selection-clamp-expected.txt" "$CLAMP_ROW"
python3 -c 'import sys; p=sys.argv[1]; d=open(p,encoding="utf-8").read(); i=d.find("SELECT_CODE_VALUE"); open(p,"w",encoding="utf-8").write(d[i:])' "$OUT/selection-clamp-expected.txt"
mouse_drag "$S" "$CLAMP_COL" "$CLAMP_ROW" 200 120
wait_for_file "$CLIP"
assert_clip_file_equals "$CLIP" "$OUT/selection-clamp-expected.txt"
assert_not_contains "selection-clamp-expected.txt" "What can I do for you?"
tmux send-keys -t "$S" C-q
sleep 0.2

# 2q) Streaming: select visible streamed assistant text mid-turn
S="e2e-select-stream-$$"
CLIP="$OUT/clip-stream.txt"
rm -f "$CLIP"
new_session "$S" 80 24 "PATH='$FAKEBIN':\$PATH ORDODEV_FAKE_CLIP='$CLIP' FAKE_SELECTION_STREAM=1 node tests/opentui/fakeApp.mjs"
wait_ready "$S"
tmux send-keys -t "$S" -l 'hello'
wait_for_absent "$S" "What can I do for you?"
tmux send-keys -t "$S" Enter
wait_for "$S" "STREAM_SELECT_ALPHA"
wait_for "$S" "esc twice to interrupt"
STREAM_ROW=$(row_of "$S" "STREAM_SELECT_ALPHA")
STREAM_COL=$(col_of_ascii "$S" "$STREAM_ROW" "STREAM_SELECT_ALPHA")
mouse_drag "$S" "$STREAM_COL" "$STREAM_ROW" "$((STREAM_COL + 18))" "$STREAM_ROW"
wait_for_file "$CLIP"
assert_clip_equals "$CLIP" "STREAM_SELECT_ALPHA"
capture "$S" "selection-streaming-80x24.txt"
assert_contains "selection-streaming-80x24.txt" "STREAM_SELECT_ALPHA"
tmux send-keys -t "$S" C-q
sleep 0.2

# 2j) Todo panel + transcript tool row (prefilled plan, 80x24)
S="e2e-todo-$$"
new_session "$S" 80 24 "FAKE_TODO_PREFILL=1 node tests/opentui/fakeApp.mjs"
wait_for "$S" "Render live todo panel"
sleep 0.15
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
sleep 0.2

# 2k) Live todowrite update during a turn + wide 120x40 layout
S="e2e-todo-live-$$"
new_session "$S" 80 24 "FAKE_SPEED=2 node tests/opentui/fakeApp.mjs"
wait_for "$S" "Welcome to OrdoDev"
tmux send-keys -t "$S" -l 'todo'
sleep 0.15
tmux send-keys -t "$S" Enter
wait_for "$S" "2/4 completed"
wait_for "$S" "Write tests"
sleep 0.15
capture "$S" "todo-live-80x24.txt"
assert_contains "todo-live-80x24.txt" "Tasks"
assert_contains "todo-live-80x24.txt" "Write tests"
assert_contains "todo-live-80x24.txt" "2/4 completed"
assert_no_internal_tools "todo-live-80x24.txt"
assert_not_contains "todo-live-80x24.txt" "todowrite"
tmux send-keys -t "$S" C-q
sleep 0.2

S="e2e-todo-wide-$$"
new_session "$S" 120 40 "FAKE_TODO_PREFILL=1 node tests/opentui/fakeApp.mjs"
wait_for "$S" "Render live todo panel"
sleep 0.15
capture "$S" "todo-120x40.txt"
assert_contains "todo-120x40.txt" "Tasks"
assert_contains "todo-120x40.txt" "Design todo schema"
assert_contains "todo-120x40.txt" "[✓]"
assert_no_internal_tools "todo-120x40.txt"
tmux send-keys -t "$S" C-q
sleep 0.2

# 3) Palette + chat at 40x20
S="e2e-40-$$"
new_session "$S" 40 20 "node tests/opentui/fakeApp.mjs"
wait_for "$S" "Welcome to OrdoDev"
tmux send-keys -t "$S" -l '/'
wait_for "$S" "Show commands and"
capture "$S" "palette-40x20.txt"
assert_contains "palette-40x20.txt" "/help"
tmux send-keys -t "$S" Escape
sleep 0.1
tmux send-keys -t "$S" BSpace
sleep 0.1
tmux send-keys -t "$S" -l 'اعمل ملف hello.py'
sleep 0.1
tmux send-keys -t "$S" Enter
wait_for "$S" "$ python hello.py"
tmux send-keys -t "$S" -l 'y'
wait_for "$S" "print(greeting"
wait_for "$S" "? shortcuts"
sleep 0.15
capture "$S" "chat-40x20.txt"
assert_no_internal_tools "chat-40x20.txt"
assert_contains "chat-40x20.txt" "python"
tmux send-keys -t "$S" C-q
sleep 0.2

# 4) Resize 120x40 -> 40x20 and quit restores terminal
S="e2e-resize-$$"
new_session "$S" 120 40 "FAKE_PREFILL=1 node tests/opentui/fakeApp.mjs; code=\$?; sleep 0.2; echo RESTORED:\$code; sleep 5"
wait_for "$S" "What can I do for you?"
sleep 0.3
capture "$S" "resize-120x40.txt"
assert_contains "resize-120x40.txt" "hello.py"
tmux resize-window -t "$S" -x 40 -y 20
sleep 0.6
capture "$S" "resize-40x20.txt"
assert_contains "resize-40x20.txt" "hello.py"
tmux resize-window -t "$S" -x 80 -y 24
sleep 0.5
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
sleep 0.15
capture "$S" "welcome-80x24.txt"
assert_contains "welcome-80x24.txt" "https://t.me/OrdoLabsBot?start=dev_dev-e2e-1"
assert_contains "welcome-80x24.txt" "Sign in to OrdoDev"
tmux send-keys -t "$S" Escape
wait_for "$S" "WELCOME_EXIT:0"
tmux kill-session -t "$S" 2>/dev/null || true

# 6) Real `ordo` CLI boot with mock server + OpenTUI default selection: streaming chat + clean exit
S="e2e-cli-$$"
PORT=$((21000 + ($$ % 10000)))
MOCK_PORT=$PORT node scripts/mock-server.mjs >/dev/null 2>&1 &
MOCK_PID=$!
sleep 0.4
HOME_DIR=$(mktemp -d /tmp/ordodev-opentui-cli-XXXXXX)
new_session "$S" 80 24 "CI=false ORDODEV_TOKEN=mock-token-123 ORDODEV_HOME='$HOME_DIR' ORDODEV_API_BASE='http://127.0.0.1:$PORT' ORDODEV_NO_DAEMON=1 node dist/main.js; code=\$?; sleep 0.2; echo CLI_EXIT:\$code; sleep 5"
wait_for "$S" "Welcome to OrdoDev" 300
sleep 0.2
tmux send-keys -t "$S" -l 'hi'
sleep 0.15
tmux send-keys -t "$S" Enter
wait_for "$S" "Hello from the Ordo mock server!" 300
wait_for "$S" "? for shortcuts" 300
sleep 0.15
capture "$S" "chat-cli-80x24.txt"
assert_contains "chat-cli-80x24.txt" "Hello from the Ordo mock server!"
tmux send-keys -t "$S" C-q
wait_for "$S" "CLI_EXIT:0" 300
sleep 0.2
capture "$S" "after-cli-exit.txt"
assert_not_contains "after-cli-exit.txt" "ExperimentalWarning: FFI"
tmux kill-session -t "$S" 2>/dev/null || true
rm -rf "$HOME_DIR"
kill "$MOCK_PID" 2>/dev/null || true
MOCK_PID=""

# 7) Real `ordo` signed-out welcome screen in OpenTUI (pending mock; cancel with Esc)
S="e2e-cli-welcome-$$"
PORT2=$((PORT + 1))
PORT=$PORT2 node tests/opentui/pendingServer.mjs >/dev/null 2>&1 &
MOCK_PID=$!
sleep 0.4
HOME_DIR2=$(mktemp -d /tmp/ordodev-opentui-welcome-XXXXXX)
new_session "$S" 80 24 "CI=false ORDODEV_TOKEN=invalid ORDODEV_HOME='$HOME_DIR2' ORDODEV_API_BASE='http://127.0.0.1:$PORT2' ORDODEV_NO_DAEMON=1 node dist/main.js; code=\$?; sleep 0.2; echo CLI_EXIT:\$code; sleep 5"
wait_for "$S" "Waiting for you to approve in Telegram" 300
sleep 0.15
capture "$S" "welcome-cli-80x24.txt"
assert_contains "welcome-cli-80x24.txt" "https://t.me/OrdoLabsBot?start=dev_e2e-pending"
assert_contains "welcome-cli-80x24.txt" "Sign in to OrdoDev"
tmux send-keys -t "$S" Escape
wait_for "$S" "CLI_EXIT:0" 300
tmux kill-session -t "$S" 2>/dev/null || true
rm -rf "$HOME_DIR2"
kill "$MOCK_PID" 2>/dev/null || true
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
