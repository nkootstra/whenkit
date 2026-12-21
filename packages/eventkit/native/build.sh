#!/bin/bash
set -euo pipefail

: "${WHENKIT_SIGN_IDENTITY:?Set WHENKIT_SIGN_IDENTITY to your Developer ID Application certificate fingerprint}"

cd ../../packages/eventkit
app=../../apps/cli/dist/Whenkit.app
package=native/WhenkitBridge
swift build --package-path "$package" -c release --arch arm64
bin=$(swift build --package-path "$package" -c release --arch arm64 --show-bin-path)
icons=dist/Whenkit.iconset
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources" "$icons"
for size in 16 32 128 256 512; do
    sips -Z "$size" native/Whenkit.png --out "$icons/icon_${size}x${size}.png" >/dev/null
    sips -Z "$((size * 2))" native/Whenkit.png --out "$icons/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$icons" -o "$app/Contents/Resources/Whenkit.icns"
install -m 755 "$bin/Whenkit" "$app/Contents/MacOS/Whenkit"
cp native/Info.plist "$app/Contents/"
codesign --force --sign "$WHENKIT_SIGN_IDENTITY" --options runtime --timestamp \
    --entitlements native/Calendar.plist "$app"
codesign --verify --strict "$app"
chmod +x ../../apps/cli/dist/cli.js
