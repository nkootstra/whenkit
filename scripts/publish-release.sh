#!/bin/bash
set -euo pipefail

[[ "$GITHUB_REPOSITORY" == nkootstra/whenkit && "$GITHUB_REF" == refs/heads/main ]]
test "$(gh api "repos/$GITHUB_REPOSITORY/commits/main" --jq .sha)" = "$GITHUB_SHA"
cd dist/release
archive="whenkit-$VERSION.tgz"
test "$(shasum -a 256 "$archive")" = "$(cat SHA256SUMS)"
expected="sha512-$(openssl dgst -sha512 -binary "$archive" | openssl base64 -A)"

# A retry can follow a successful upload whose registry verification timed out.
versions=$(npm view whenkit versions --json --prefer-online)
if ! grep -Fq "\"$VERSION\"" <<< "$versions"; then
  npm publish "./$archive" --ignore-scripts --access public --provenance
fi

# npm can take several minutes to show a new version.
for _ in {1..60}; do
  if actual=$(npm view "whenkit@$VERSION" dist.integrity --prefer-online 2>/dev/null); then
    test "$actual" = "$expected" || { echo "Registry archive differs from the tested build."; exit 1; }
    exit 0
  fi
  sleep 10
done
echo "Could not verify the package on npm."
exit 1
