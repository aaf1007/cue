#!/bin/sh
# Run after stapling the disk image. Keep this separate from the local packaging path.
set -eu
if [ "$#" -lt 1 ] || [ "$#" -gt 2 ] || [ ! -f "$1" ] || [ -L "$1" ] ||
   { [ "$#" -eq 2 ] && [ "$2" != --update-zip ]; }; then
  echo "Usage: $0 <stapled Cue disk image> [--update-zip]" >&2
  exit 2
fi
image=$(cd "$(dirname "$1")" && pwd -P)/$(basename "$1")
version=$(/usr/bin/plutil -extract version raw "$(dirname "$0")/../package.json")

verify_ticket() {
  /usr/bin/codesign --verify --strict --deep -R="identifier \"$2\" and anchor apple generic" "$1"
  /usr/bin/xcrun stapler validate "$1"
}

developer_team() {
  details=$(/usr/bin/codesign -d --verbose=4 "$1" 2>&1)
  team=$(printf '%s\n' "$details" | /usr/bin/sed -n 's/^TeamIdentifier=//p')
  if ! printf '%s\n' "$details" | /usr/bin/grep -q '^Authority=Developer ID Application:' ||
     [ -z "$team" ] || [ "$team" = 'not set' ]; then
    echo "Expected a Developer ID Application signature on $1" >&2
    return 1
  fi
  printf '%s\n' "$team"
}

verify_ticket "$image" com.aaf1007.cue.dmg
team=$(developer_team "$image")
# Updates must keep the Developer ID team that signed the original v0.1.0 download.
if [ "$team" != F2MNUMQCAY ]; then
  echo 'Unexpected Cue signing team.' >&2
  exit 1
fi
/usr/sbin/spctl --assess -vv --type open --context context:primary-signature "$image"
/usr/bin/hdiutil verify "$image"

mount=$(/usr/bin/mktemp -d "${TMPDIR:-/tmp}/cue-release-check.XXXXXXXX")
trap '/bin/rmdir "$mount"' EXIT
/usr/bin/hdiutil attach -readonly -nobrowse -noautoopen -mountpoint "$mount" "$image"
trap '/usr/bin/hdiutil detach "$mount" && /bin/rmdir "$mount"' EXIT
app="$mount/Cue.app"
if [ ! -d "$app" ] || [ -L "$app" ] || [ "$(/usr/bin/readlink "$mount/Applications")" != /Applications ]; then
  echo 'Expected Cue.app and the Applications shortcut in the disk image.' >&2
  exit 1
fi
verify_ticket "$app" com.aaf1007.cue
app_team=$(developer_team "$app")
if [ "$app_team" != "$team" ]; then
  echo 'The app and installer were signed by different teams.' >&2
  exit 1
fi
if [ "$(/usr/bin/plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist")" != "$version" ]; then
  echo "Expected Cue version $version." >&2
  exit 1
fi
/usr/bin/syspolicy_check distribution "$app"
/usr/sbin/spctl --assess -vv --type execute "$app"

if [ "$#" -eq 1 ]; then exit 0; fi

# Build the update from the exact app that passed the installer checks.
manifest="$app/Contents/Resources/app/package.json"
channel=$(/usr/bin/plutil -extract cueUpdates raw "$manifest")
if [ "${CUE_RELEASE_CHANNEL:-$channel}" != "$channel" ]; then
  echo 'The installed update channel does not match the requested release.' >&2
  exit 1
fi
if { [ "$channel" != stable ] && [ "$channel" != preview ]; } ||
   [ "$(/usr/bin/plutil -extract version raw "$manifest")" != "$version" ]; then
  echo 'Expected an update-enabled release with matching app and runtime versions.' >&2
  exit 1
fi
runtime="$app/Contents/MacOS/Cue Runtime"
requirement=$(/usr/bin/codesign -d -r- "$runtime" 2>&1 | /usr/bin/sed -n 's/^designated => //p')
if [ -z "$requirement" ] || [ "$(developer_team "$runtime")" != "$team" ]; then
  echo 'Cannot verify the update signing identity.' >&2
  exit 1
fi
/usr/bin/codesign --verify --strict --deep -R="$requirement" "$app"

output="$(dirname "$image")/Cue-$version-arm64.zip"
if [ -e "$output" ] || [ -L "$output" ]; then
  echo "Refusing to replace $output" >&2
  exit 1
fi
work=$(/usr/bin/mktemp -d "$(dirname "$image")/.cue-update.XXXXXXXX")
trap '/bin/rm -rf "$work"; /usr/bin/hdiutil detach "$mount" && /bin/rmdir "$mount"' EXIT
/usr/bin/ditto -c -k --sequesterRsrc --keepParent "$app" "$work/update.zip"
/usr/bin/ditto -x -k "$work/update.zip" "$work/unpacked"
verify_ticket "$work/unpacked/Cue.app" com.aaf1007.cue
/usr/bin/codesign --verify --strict --deep -R="$requirement" "$work/unpacked/Cue.app"
/bin/ln "$work/update.zip" "$output"
echo "Verified $channel update for v$version"
/usr/bin/shasum -a 256 "$output"
