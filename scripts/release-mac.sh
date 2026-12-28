#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
work="$PWD/dist/release"
version=$(node -p 'require("./package.json").version')
app="$work/bundle/Cue.app"
sources="$work/Cue-$version-media-sources"
export PATH="$work/venv/bin:$PATH"
channel=${1:-}
case "$channel" in
  local)
    node scripts/prepare-mac-release.mjs "$sources" "$work/tools" "$work/bundle" --local
    npm run verify:desktop -- --app "$app"
    node scripts/make-mac-dmg.mjs "$app" "$work" --local
    exit 0 ;;
  preview|stable) ;;
  *) echo "Expected local, preview or stable" >&2; exit 2 ;;
esac

# Only the protected GitHub job imports keys, into a disposable runner keychain.
[[ ${GITHUB_ACTIONS:-} == true && ${GITHUB_REF:-} == refs/heads/main ]] || exit 1
: "${MAC_CERTIFICATE_P12:?Missing certificate}" "${MAC_CERTIFICATE_PASSWORD:?Missing certificate password}"
: "${ASC_KEY_P8:?Missing API key}" "${ASC_KEY_ID:?Missing key ID}" "${ASC_ISSUER_ID:?Missing issuer ID}"
umask 077
private=$(mktemp -d "$RUNNER_TEMP/cue-sign.XXXXXXXX")
keychain="$private/signing.keychain-db"
cleanup() {
  security delete-keychain "$keychain" >/dev/null 2>&1 || true
  rm -rf "$private"
}
trap cleanup EXIT
printf '%s' "$MAC_CERTIFICATE_P12" | base64 -D > "$private/cert.p12"
printf '%s' "$ASC_KEY_P8" | base64 -D > "$private/key.p8"
notary=(--key "$private/key.p8" --key-id "$ASC_KEY_ID" --issuer "$ASC_ISSUER_ID")
password=$MAC_CERTIFICATE_PASSWORD
unset MAC_CERTIFICATE_PASSWORD MAC_CERTIFICATE_P12 ASC_KEY_P8 ASC_KEY_ID ASC_ISSUER_ID
unlock=$(openssl rand -hex 32)
security create-keychain -p "$unlock" "$keychain"
security set-keychain-settings -lut 10800 "$keychain"
security unlock-keychain -p "$unlock" "$keychain"
security import "$private/cert.p12" -k "$keychain" -P "$password" -T /usr/bin/codesign
rm "$private/cert.p12"
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$unlock" "$keychain" >/dev/null
security list-keychains -d user -s "$keychain"
signer=$(security find-identity -v -p codesigning "$keychain" | awk '/Developer ID Application: .*\(F2MNUMQCAY\)/ {print $2}')
[[ $signer =~ ^[0-9A-F]{40}$ ]] || { echo "Expected one Cue Developer ID identity." >&2; exit 1; }
xcrun notarytool history "${notary[@]}" >/dev/null
notarize() {
  xcrun notarytool submit "$1" "${notary[@]}" --wait --timeout 45m --output-format json > "$private/result.json"
  if [[ $(plutil -extract status raw "$private/result.json") != Accepted ]]; then
    echo "Apple rejected submission $(plutil -extract id raw "$private/result.json")" >&2
    exit 1
  fi
  xcrun stapler staple "$2"
  xcrun stapler validate "$2"
}

set -- "$sources" "$work/tools" "$work/bundle" "$signer"
if [[ $channel == preview ]]; then set -- "$@" --preview; fi
node scripts/prepare-mac-release.mjs "$@"
ditto -c -k --sequesterRsrc --keepParent "$app" "$work/submission.zip"
notarize "$work/submission.zip" "$app"
mkdir "$work/assets"
node scripts/make-mac-dmg.mjs "$app" "$work/assets" "$signer"
base="Cue-$version-arm64"
image="$work/assets/$base.dmg"
notarize "$image" "$image"
CUE_RELEASE_CHANNEL="$channel" scripts/check-mac-release.sh "$image" --update-zip
mv "$sources.tar.gz" "$work/assets/"
cd "$work/assets"
shasum -a 256 "$base.dmg" "$base.zip" "Cue-$version-media-sources.tar.gz" > SHA256SUMS.txt
echo "manifest=$(shasum -a 256 SHA256SUMS.txt | cut -d' ' -f1)" >> "$GITHUB_OUTPUT"
