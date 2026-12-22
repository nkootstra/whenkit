#!/bin/bash
set -euo pipefail

root=$PWD
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
mkdir -p apps/cli .changeset bin
export GITHUB_OUTPUT="$work/output" GITHUB_REPOSITORY=nkootstra/whenkit
export GITHUB_REF=refs/heads/main GITHUB_SHA=abc MODE=publish VERSION=0.1.10
export PATH="$work/bin:$PATH"

cat > bin/gh <<'SH'
#!/bin/bash
echo "${MAIN:-abc}"
SH
cat > bin/npm <<'SH'
#!/bin/bash
case "$*" in
  'view whenkit version --prefer-online') echo "${LATEST:-0.1.9}" ;;
  'view whenkit versions --json --prefer-online') echo "[\"${LATEST:-0.1.9}\"]" ;;
  "publish ./whenkit-$VERSION.tgz --ignore-scripts --access public --provenance") echo published >> "$GITHUB_OUTPUT" ;;
  "view whenkit@$VERSION dist.integrity --prefer-online") echo "$INTEGRITY" ;;
  *) exit 1 ;;
esac
SH
chmod +x bin/*
reject() {
  if bash "$root/scripts/$1-release.sh"; then
    echo "Expected $1 to fail." >&2
    exit 1
  fi
}
echo '{"version":"0.1.10"}' > apps/cli/package.json
printf '## 0.1.10\n\nNew release\n\n## 0.1.9\nOld release\n' > apps/cli/CHANGELOG.md
LATEST=0.1.10 reject prepare
LATEST=0.2.0 reject prepare
touch .changeset/pending.md
reject prepare
rm .changeset/pending.md
bash "$root/scripts/prepare-release.sh"
grep -qx 'version=0.1.10' "$GITHUB_OUTPUT"
test "$(grep -v '^$' dist/release/notes.md)" = "New release"

archive="whenkit-$VERSION.tgz"
echo approved > "dist/release/$archive"
(cd dist/release && shasum -a 256 "$archive" > SHA256SUMS)
INTEGRITY="sha512-$(openssl dgst -sha512 -binary "dist/release/$archive" | openssl base64 -A)"
export INTEGRITY
MAIN=changed reject publish
GITHUB_REF=refs/heads/topic reject publish
LATEST=$VERSION INTEGRITY=wrong reject publish
LATEST=$VERSION bash "$root/scripts/publish-release.sh"
echo tampered > "dist/release/$archive"
reject publish
echo approved > "dist/release/$archive"
bash "$root/scripts/publish-release.sh"
test "$(grep -c '^published$' "$GITHUB_OUTPUT")" = 1

# A fresh runner has no Developer ID identity in its login keychain.
cat > bin/security <<'SH'
#!/bin/bash
case "$1" in
  create-keychain) echo "${!#}" > signing-keychain ;;
  list-keychains)
    if [[ "$*" == *" -s "* ]]; then
      printf '%s\n' "${@:5}" > search-list
    else
      echo '    "/existing/user login.keychain-db"'
    fi ;;
  find-identity)
    echo '  1) AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA "Developer ID Application: Test (WQ8V5KRNUG)"' ;;
esac
SH
cat > bin/codesign <<'SH'
#!/bin/bash
set -eu
grep -Fxq "$(cat signing-keychain)" search-list || { echo "No identity found" >&2; exit 1; }
grep -Fxq "/existing/user login.keychain-db" search-list
SH
# Pass the fixture through without requiring the macOS base64 flags on Linux.
printf '#!/bin/bash\ncat\n' > bin/base64
chmod +x bin/security bin/codesign bin/base64
DEVELOPER_ID_P12=test DEVELOPER_ID_PASSWORD=test bash "$root/scripts/sign-release.sh"
echo "Release checks passed."
