#!/bin/bash
set -euo pipefail
umask 077
work=$(mktemp -d)
keychain="$work/signing.keychain-db"
trap 'security delete-keychain "$keychain" 2>/dev/null || true; rm -rf "$work"' EXIT

# codesign also looks up the identity through the user search list.
keychains=("$keychain")
while IFS= read -r entry; do
  keychains+=("$entry")
done < <(security list-keychains -d user | sed -E 's/^[[:space:]]*"//; s/"$//')

password=$(openssl rand -hex 32)
security create-keychain -p "$password" "$keychain"
security unlock-keychain -p "$password" "$keychain"
printf '%s' "$DEVELOPER_ID_P12" | base64 -D > "$work/identity.p12"
security import "$work/identity.p12" -k "$keychain" -P "$DEVELOPER_ID_PASSWORD" -T /usr/bin/codesign
unset DEVELOPER_ID_P12 DEVELOPER_ID_PASSWORD
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$password" "$keychain" >/dev/null
security list-keychains -d user -s "${keychains[@]}"
identity=$(security find-identity -v -p codesigning "$keychain" |
  awk '/Developer ID Application: .*\(WQ8V5KRNUG\)/ {print $2}')
[[ "$identity" =~ ^[A-F0-9]{40}$ ]] || { echo "Expected one Whenkit Developer ID identity." >&2; exit 1; }
codesign --force --sign "$identity" --options runtime --timestamp \
  --entitlements packages/eventkit/native/Calendar.plist apps/cli/dist/Whenkit.app
