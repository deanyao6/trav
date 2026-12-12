#!/bin/bash
# Starts the Trav server on the Mac mini (T-228, docs/MACMINI.md). launchd runs
# this through deploy/com.trav.server.plist.example; you can also run it by hand.
#
# - cd to the repo (wherever it was cloned), so .env and .trav/ are found;
# - a PATH that finds Homebrew's or the official installer's node under launchd,
#   which starts with a bare PATH and no shell profile;
# - creates .trav/logs/ (launchd writes stdout/stderr there) and renames a log
#   past 50 MB to *.1 (launchd opened it already, so the fresh file starts at the next start);
# - execs node, so launchd's stop signal reaches the server directly.
#
# No secrets here: the server reads <repo>/.env itself (apps/server/src/env.ts).
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO"

export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

mkdir -p .trav/logs
for f in .trav/logs/server.out.log .trav/logs/server.err.log; do
  if [ -f "$f" ] && [ "$(stat -f %z "$f")" -gt 52428800 ]; then
    mv -f "$f" "$f.1"
  fi
done

if ! command -v node >/dev/null 2>&1; then
  echo "trav-start: node not found on PATH (install Node 22.13+ with Homebrew or nodejs.org)" >&2
  exit 78
fi
if [ ! -d node_modules ]; then
  echo "trav-start: node_modules missing (run pnpm install in the repo)" >&2
  exit 78
fi

exec node --import tsx apps/server/src/main.ts "$@"
