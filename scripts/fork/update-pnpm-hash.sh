#!/usr/bin/env bash
set -euo pipefail

# Refresh pnpmDepsHash in nix/version.nix after pnpm-lock.yaml changes.

REPO_ROOT="$(git rev-parse --show-toplevel)"
cd "$REPO_ROOT"

VERSION_FILE="nix/version.nix"
FAKE_HASH="sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="

OLD_HASH="$(sed -n 's/^[[:space:]]*pnpmDepsHash = "\([^"]*\)";/\1/p' "$VERSION_FILE")"
if [[ -z "$OLD_HASH" ]]; then
  echo "error: could not find pnpmDepsHash in $VERSION_FILE" >&2
  exit 1
fi

restore_old_hash() {
  sed -i "s|pnpmDepsHash = \"[^\"]*\";|pnpmDepsHash = \"${OLD_HASH}\";|" "$VERSION_FILE"
}
trap restore_old_hash ERR

sed -i "s|pnpmDepsHash = \"[^\"]*\";|pnpmDepsHash = \"${FAKE_HASH}\";|" "$VERSION_FILE"

echo "==> Computing new pnpmDepsHash via nix build .#t3code-unwrapped.pnpmDeps ..."
BUILD_LOG="$(nix build --no-link .#t3code-unwrapped.pnpmDeps 2>&1 || true)"

NEW_HASH="$(printf '%s\n' "$BUILD_LOG" | sed -n 's/^[[:space:]]*got:[[:space:]]*\(sha256-[A-Za-z0-9+/=]*\)$/\1/p' | tail -n 1)"
if [[ -z "$NEW_HASH" ]]; then
  echo "error: failed to extract new pnpmDepsHash from nix output:" >&2
  printf '%s\n' "$BUILD_LOG" >&2
  restore_old_hash
  exit 1
fi

trap - ERR
sed -i "s|pnpmDepsHash = \"[^\"]*\";|pnpmDepsHash = \"${NEW_HASH}\";|" "$VERSION_FILE"
echo "==> Updated pnpmDepsHash in $VERSION_FILE:"
echo "    $NEW_HASH"
