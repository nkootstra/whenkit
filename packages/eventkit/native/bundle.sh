#!/bin/bash
set -euo pipefail

cd ../../packages/eventkit
app=../../apps/cli/dist/Whenkit.app
package=native/WhenkitBridge
swift build --package-path "$package" -c release --arch arm64
bin=$(swift build --package-path "$package" -c release --arch arm64 --show-bin-path)
icons=dist/Whenkit.iconset
rm -rf "$app" "$icons"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources" "$icons"
for size in 16 32 128 256 512; do
    sips -Z "$size" native/Whenkit.png --out "$icons/icon_${size}x${size}.png" >/dev/null
    sips -Z "$((size * 2))" native/Whenkit.png --out "$icons/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$icons" -o "$app/Contents/Resources/Whenkit.icns"
install -m 755 "$bin/Whenkit" "$app/Contents/MacOS/Whenkit"
cp native/Info.plist "$app/Contents/"
version=$(node -p "require('../../apps/cli/package.json').version")
plutil -insert CFBundleShortVersionString -string "$version" "$app/Contents/Info.plist"
plutil -insert CFBundleVersion -string "$(git rev-list --count HEAD)" "$app/Contents/Info.plist"
chmod +x ../../apps/cli/dist/cli.js
