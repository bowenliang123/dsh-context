#!/usr/bin/env bash
# The pre-commit gate: fmt, lint:fix, typecheck and test in sequence (stops on first failure). A green run fingerprints the
# worktree into .tmp/check.stamp so husky skips unchanged content; the stamp expires after STAMP_TTL_MIN because gitignored
# inputs (lib/, node_modules, baselines) can drift un-fingerprinted. `--full` always re-runs.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

STAMP=".tmp/check.stamp"
INDEX=".tmp/check-index"
STAMP_TTL_MIN=60

# The fingerprint is the worktree's tree object, built through a THROWAWAY index: staged, unstaged and untracked files all count; gitignored outputs do not.
fingerprint() {
  local tree
  mkdir -p .tmp
  rm -f "$INDEX"
  if ! GIT_INDEX_FILE="$INDEX" git add -A -- . >/dev/null; then
    rm -f "$INDEX"
    return 1
  fi
  tree="$(GIT_INDEX_FILE="$INDEX" git write-tree)" || tree=""
  rm -f "$INDEX"
  [[ -n "$tree" ]] || return 1
  printf '%s\n' "$tree"
}

FULL=0
[[ "${1:-}" == "--full" ]] && FULL=1

# Command substitutions do not inherit errexit on bash 3.2 (macOS), so every fingerprint call checks status explicitly.
BEFORE="$(fingerprint)" || { echo "==> check: cannot fingerprint the worktree" >&2; exit 1; }
if (( FULL == 0 )) && [[ -f "$STAMP" ]] && [[ "$(cat "$STAMP")" == "$BEFORE" ]] \
  && [[ -n "$(find "$STAMP" -mmin "-$STAMP_TTL_MIN" 2>/dev/null)" ]]; then
  echo "==> check: worktree unchanged since the last green gate — skipping. Run 'pnpm run check --full' to force a full run."
  exit 0
fi

echo "==> check: fmt"
pnpm run fmt

echo "==> check: lint:fix"
pnpm run lint:fix

# Fingerprint after fmt/lint:fix so their auto-fixes pass; only changes after this point invalidate the stamp.
BASE="$(fingerprint)" || { echo "==> check: cannot fingerprint the worktree" >&2; exit 1; }

echo "==> check: typecheck"
pnpm run typecheck

echo "==> check: test"
pnpm run test

# A gate run over a moving worktree proves nothing: an edit during the run must not be stamped as verified.
AFTER="$(fingerprint)" || { echo "==> check: cannot fingerprint the worktree" >&2; exit 1; }
if [[ "$BASE" != "$AFTER" ]]; then
  echo "==> check: the worktree changed while the gate ran — re-run before committing." >&2
  exit 1
fi

printf '%s\n' "$AFTER" > "$STAMP"
echo "==> check passed: fmt, lint:fix, typecheck and test (100% per-file coverage)"
