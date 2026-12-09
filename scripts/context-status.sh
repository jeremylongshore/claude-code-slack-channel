#!/usr/bin/env bash
# SessionStart hook (ccsc-gmt3.4): print a short code-index status when the maintainer's
# code-intel CLI is installed, so an agent knows the index exists and is fresh.
#
# Silent no-op unless CODE_INTEL_HOME points at an install (set in the uncommitted
# .claude/settings.local.json), node is on PATH and node_modules/typescript exists.
# Disable with CTX_DISABLE=1. Never fails the session: every path exits 0.
# A slow refresh (cold cache) is moved to the background instead of delaying startup.

[ "${CTX_DISABLE:-}" = 1 ] && exit 0
home="${CODE_INTEL_HOME:-}"
[ -n "$home" ] && [ -f "$home/code-intel.mjs" ] || exit 0
command -v node >/dev/null 2>&1 || exit 0
cd "${CLAUDE_PROJECT_DIR:-.}" 2>/dev/null || exit 0
[ -d node_modules/typescript ] || exit 0
if ! command -v timeout >/dev/null 2>&1 || ! command -v setsid >/dev/null 2>&1; then
  echo "code-intel: installed, but this host lacks timeout or setsid, so the session-start check is skipped"
  exit 0
fi

out=$(timeout 3 node "$home/code-intel.mjs" status --brief 2>&1)
rc=$?
if [ "$rc" -eq 0 ]; then
  printf '%s\n' "$out"
elif [ "$rc" -eq 124 ]; then
  (setsid node "$home/code-intel.mjs" status >/dev/null 2>&1 &)
  echo "code-intel: index is warming in the background (cold cache)"
else
  echo "code-intel: status failed (exit $rc): $(printf '%s' "$out" | tail -n 1)"
  exit 0
fi
echo "Code questions: node \$CODE_INTEL_HOME/code-intel.mjs def|callers|tests|impact|auth|similar NAME. Module notes: 000-docs/context/."
exit 0
