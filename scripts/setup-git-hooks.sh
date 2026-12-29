#!/usr/bin/env sh
set -eu

REPO_ROOT="$(git rev-parse --show-toplevel)"
HOOK_FILE="$REPO_ROOT/.githooks/commit-msg"

if [ ! -f "$HOOK_FILE" ]; then
  echo "ERROR: no se encontro $HOOK_FILE" >&2
  exit 1
fi

chmod +x "$HOOK_FILE"
git config commit.template .gitmessage
git config core.hooksPath .githooks

echo "Git hooks configurados en: $REPO_ROOT"
echo "  commit.template = $(git config --get commit.template)"
echo "  core.hooksPath  = $(git config --get core.hooksPath)"
echo "  hook path       = $(git rev-parse --git-path hooks/commit-msg)"
