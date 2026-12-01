#!/usr/bin/env bash
# Scan every ancestor of the authenticated push commit, including deleted files.
# Checkout's other fetched refs are not part of this main publication.
set -euo pipefail

if [[ ! ${GITHUB_SHA:-} =~ ^[0-9a-f]{40}$ ]]; then
  echo 'secret-scan: expected a full event commit SHA' >&2
  exit 1
fi

exec gitleaks git --log-opts="$GITHUB_SHA" --redact --verbose --exit-code 1
