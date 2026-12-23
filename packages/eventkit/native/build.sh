#!/bin/bash
set -euo pipefail

: "${WHENKIT_SIGN_IDENTITY:?Set WHENKIT_SIGN_IDENTITY to your Developer ID Application certificate fingerprint}"

cd "$(dirname "$0")/.."
bash native/bundle.sh
app=../../apps/cli/dist/Whenkit.app
codesign --force --sign "$WHENKIT_SIGN_IDENTITY" --options runtime --timestamp \
    --entitlements native/Calendar.plist "$app"
codesign --verify --strict "$app"
