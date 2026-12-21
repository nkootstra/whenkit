#!/bin/bash
set -euo pipefail

app=apps/cli/dist/Whenkit.app
zip=apps/cli/dist/Whenkit.zip
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
printf '%s' "$ASC_KEY_P8" | base64 -D > "$work/AuthKey_$ASC_KEY_ID.p8"
unset ASC_KEY_P8

codesign --verify --strict -R='anchor apple generic and identifier "nl.nkootstra.whenkit" and certificate leaf[subject.OU] = "WQ8V5KRNUG"' "$app"
ditto -c -k --keepParent "$app" "$zip"
xcrun notarytool submit "$zip" --key "$work/AuthKey_$ASC_KEY_ID.p8" --key-id "$ASC_KEY_ID" --issuer "$ASC_ISSUER_ID" --wait --output-format json |
  node -e '
    const result = JSON.parse(require("node:fs").readFileSync(0, "utf8"))
    console.log("Apple submission", result.id, result.status)
    if (result.status !== "Accepted") process.exit(1)
  '
xcrun stapler staple "$app"
xcrun stapler validate "$app"
spctl --assess --type execute --verbose=4 "$app"
