#!/bin/bash
set -euo pipefail

root=$PWD
mkdir -p coverage
work=$(mktemp -d "$root/coverage/run.XXXXXXXX")
trap 'rm -rf "$work"' EXIT

# Use unbundled modules so each source file has one identity across CLI and package tests.
cp tsconfig.base.json server.json "$work"
mkdir -p "$work/node_modules/@whenkit"
for pkg in packages/core packages/ical packages/eventkit apps/cli; do
  mkdir -p "$work/$pkg"
  cp -R "$pkg"/{package.json,tsconfig.json,src,test} "$work/$pkg/"
  ln -s "$work/$pkg" "$work/node_modules/@whenkit/${pkg##*/}"
  tsc -p "$work/$pkg" --sourceMap --inlineSources --declaration false
done
ln -s dist "$work/apps/cli/.test-dist"
(
  cd "$work"
  export NODE_V8_COVERAGE="$work/raw"
  for pkg in packages/* apps/cli; do
    (cd "$pkg" && node --import "$root/scripts/coverage-env.mjs" --test test/*.test.js)
  done
  unset NODE_V8_COVERAGE
)

bridge=packages/eventkit/native/WhenkitBridge
swift test --package-path "$bridge" --scratch-path "$work/swift" --enable-code-coverage
binary="$work/swift/debug/Whenkit"
profile="$work/swift/debug/codecov/default.profdata"
xcrun llvm-cov report "$binary" -instr-profile="$profile" | tee coverage/swift.txt
xcrun llvm-cov export "$binary" -instr-profile="$profile" -summary-only > "$work/swift.json"
(cd "$work" && node "$root/scripts/coverage-report.mjs")
