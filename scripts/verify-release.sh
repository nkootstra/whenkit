#!/bin/bash
set -euo pipefail
version=$(node -p "require('./apps/cli/package.json').version")
WHENKIT_RELEASE=1 npm run test:package | tee dist/release/install.log
prefix=$(sed -n 's/^Verified installation at //p' dist/release/install.log)
test -n "$prefix"
archive="whenkit-$version.tgz"
cp "$prefix/$archive" dist/release/
cd dist/release
npm publish "./$archive" --dry-run --ignore-scripts --access public
shasum -a 256 "$archive" > SHA256SUMS
shasum -a 256 -c SHA256SUMS
