#!/bin/bash
set -euo pipefail

checks="$PWD/test/installed.mjs"
version=$(node -p "require('./package.json').version")
prefix=$(mktemp -d)
archive=$(npm pack --silent --ignore-scripts --pack-destination "$prefix")
cd "$prefix"
npm install --global --prefix "$prefix" --ignore-scripts --no-audit --no-fund "./$archive"
app="$prefix/lib/node_modules/whenkit/dist/Whenkit.app"
codesign --verify --strict "$app"
test -x "$app/Contents/MacOS/Whenkit"
test "$(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist")" = "$version"
if [[ ${WHENKIT_RELEASE:-} == 1 ]]; then
  xcrun stapler validate "$app"
  spctl --assess --type execute --verbose=4 "$app"
fi
icon=$(plutil -extract CFBundleIconFile raw "$app/Contents/Info.plist")
iconutil -c iconset "$app/Contents/Resources/$icon" -o "$prefix/Whenkit.iconset"
for size in 16 32 128 256 512; do
  test -s "$prefix/Whenkit.iconset/icon_${size}x${size}.png"
  test -s "$prefix/Whenkit.iconset/icon_${size}x${size}@2x.png"
done
export HOME="$prefix"
test "$(./bin/whenkit --version)" = "$version"
test -s "$prefix/lib/node_modules/whenkit/dist/worker.js"
test -s "$prefix/lib/node_modules/whenkit/dist/skills/whenkit/SKILL.md"
./bin/whenkit mcp install planner --dry-run --json | grep -q '"outcome":"preview"'
./bin/whenkit mcp </dev/null
node "$checks" "$prefix/lib/node_modules/whenkit"
test ! -e "$HOME/.whenkit"
for _ in {1..10}; do
  status=0
  output=$(./bin/whenkit doctor 2>&1) || status=$?
  echo "$output"
  case "$status:$output" in
    "0:Whenkit v1 protocol. Calendar access: fullAccess."|"3:Calendar access: "*) ;;
    *) exit 1 ;;
  esac
done
mv "$app" "$prefix/Whenkit.app"
status=0
./bin/whenkit doctor 2>/dev/null || status=$?
test "$status" = 4
mv "$prefix/Whenkit.app" "$app"
echo "Verified installation at $prefix"
