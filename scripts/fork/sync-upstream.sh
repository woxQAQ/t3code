#!/usr/bin/env bash
set -euo pipefail

# Sync this fork with an upstream stable release tag (vX.Y.Z).
# Usage:
#   ./scripts/fork/sync-upstream.sh              # show latest upstream tag vs current baseline
#   ./scripts/fork/sync-upstream.sh v0.1.16      # fetch, inspect packaging risks, and merge v0.1.16

REPO_ROOT="$(git rev-parse --show-toplevel)"
cd "$REPO_ROOT"

VERSION_FILE="nix/version.nix"
CURRENT_TAG="$(sed -n 's/^[[:space:]]*upstreamTag = "\([^"]*\)";/\1/p' "$VERSION_FILE")"

latest_upstream_tag() {
  git ls-remote --tags --refs upstream 'refs/tags/v[0-9]*.[0-9]*.[0-9]*' \
    | awk '{print $2}' \
    | sed 's|^refs/tags/||' \
    | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' \
    | sort -V \
    | tail -n 1
}

if [[ $# -eq 0 ]]; then
  LATEST="$(latest_upstream_tag)"
  echo "Current baseline : ${CURRENT_TAG:-unknown}"
  echo "Latest upstream  : ${LATEST:-unknown}"
  if [[ -n "$LATEST" && "$LATEST" != "$CURRENT_TAG" ]]; then
    echo
    echo "Run to sync:"
    echo "  ./scripts/fork/sync-upstream.sh $LATEST"
  else
    echo "Already up to date."
  fi
  exit 0
fi

TARGET_TAG="$1"
if [[ ! "$TARGET_TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "error: expected a stable semver tag like v0.1.16, got '$TARGET_TAG'" >&2
  exit 1
fi

if ! git diff --quiet || ! git diff --cached --quiet; then
  echo "error: working tree has uncommitted changes; commit or stash them first." >&2
  exit 1
fi

echo "==> Fetching upstream tag $TARGET_TAG (--no-tags)"
git fetch upstream tag "$TARGET_TAG" --no-tags

if [[ -n "$CURRENT_TAG" ]] && git rev-parse --verify -q "$CURRENT_TAG^{commit}" >/dev/null; then
  echo
  echo "==> Upstream commits ($CURRENT_TAG..$TARGET_TAG):"
  git log --oneline "${CURRENT_TAG}..${TARGET_TAG}" | head -n 40
  COMMIT_COUNT="$(git rev-list --count "${CURRENT_TAG}..${TARGET_TAG}")"
  echo "    (total: $COMMIT_COUNT commits)"

  echo
  echo "==> Nix packaging risk check ($CURRENT_TAG..$TARGET_TAG):"
  WATCH_PATHS=(
    "pnpm-lock.yaml"
    "package.json"
    "pnpm-workspace.yaml"
    "apps/desktop/package.json"
    "scripts/lib/third-party-licenses.ts"
    "apps/desktop/src/app/DesktopEnvironment.ts"
    "apps/server/src/preview/PreviewBrowser.ts"
    "packages/shared/src/relayClient.ts"
    "native"
  )
  CHANGED="$(git diff --stat "${CURRENT_TAG}..${TARGET_TAG}" -- "${WATCH_PATHS[@]}")"
  if [[ -n "$CHANGED" ]]; then
    echo "$CHANGED"
  else
    echo "    No Nix-sensitive packaging files changed."
  fi
fi

echo
echo "==> Merging $TARGET_TAG into $(git branch --show-current)"
if git merge "$TARGET_TAG" -m "chore(sync): merge upstream $TARGET_TAG"; then
  echo
  echo "==> Merge succeeded cleanly."
  echo "Next steps:"
  echo "  1. Update upstreamTag / version in $VERSION_FILE (e.g. ${TARGET_TAG#v}-wox.1)"
  echo "  2. If pnpm-lock.yaml changed: ./scripts/fork/update-pnpm-hash.sh"
  echo "  3. Verify build: nix build .#t3code-desktop"
  echo "  4. Tag & push: git tag ${TARGET_TAG}-wox.1 && git push origin main --tags"
else
  echo
  echo "==> Merge paused for conflict resolution (zdiff3 + rerere active)."
  echo "After resolving conflicts and running 'git merge --continue':"
  echo "  1. Update upstreamTag / version in $VERSION_FILE (e.g. ${TARGET_TAG#v}-wox.1)"
  echo "  2. If pnpm-lock.yaml changed: ./scripts/fork/update-pnpm-hash.sh"
  echo "  3. Verify build: nix build .#t3code-desktop"
  echo "  4. Tag & push: git tag ${TARGET_TAG}-wox.1 && git push origin main --tags"
  exit 1
fi
