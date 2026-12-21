#!/bin/bash
set -euo pipefail

version=$(node -p "require('./apps/cli/package.json').version")
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Expected a stable version." >&2; exit 1; }
if compgen -G '.changeset/*.md' >/dev/null; then
  echo "Run npm run version-packages and commit the result first." >&2
  exit 1
fi

if [[ ${MODE:-verify} == publish ]]; then
  latest=$(npm view whenkit version --prefer-online)
  node -e '
    const [current, next] = process.argv.slice(1)
    if (!/^\d+\.\d+\.\d+$/.test(current) || next.localeCompare(current, "en", {numeric: true}) <= 0) {
      console.error("Choose a newer version than", current)
      process.exit(1)
    }
  ' "$latest" "$version"
fi

mkdir -p dist/release
awk -v version="$version" '
  /^## / { if (show) exit; show = ($2 == version); next }
  show { print }
' apps/cli/CHANGELOG.md > dist/release/notes.md
grep -q '[^[:space:]]' dist/release/notes.md || { echo "Missing changelog for $version." >&2; exit 1; }

echo "version=$version" >> "$GITHUB_OUTPUT"
