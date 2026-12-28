#!/bin/bash
# The previous release supplies the upstream source tarballs, patches and notices.
# Never execute scripts from the download. Refresh the recipes and their manifest.
set -euo pipefail
work="$PWD/dist/release"
if [[ -e $work ]]; then
  echo "Move the previous $work aside before making a new installer." >&2
  exit 1
fi
mkdir "$work"
if [[ ${GITHUB_ACTIONS:-} == true ]] && ! command -v pkg-config >/dev/null; then brew install pkgconf; fi
python3 -m venv "$work/venv"
"$work/venv/bin/python" -m pip install meson==1.10.1 ninja==1.13.2 dmgbuild==2.0.0
export PATH="$work/venv/bin:$PATH"
version=$(node -p 'require("./package.json").version')
sources="Cue-$version-media-sources"
if [[ $(node -p 'require("./node_modules/@remotion/compositor-darwin-arm64/package.json").version') != 4.0.548 ]]; then
  echo 'Update the pinned compositor sources before releasing this renderer.' >&2
  exit 1
fi
curl --fail --location --retry 3 --output "$work/inputs.tar.gz" \
  https://github.com/aaf1007/cue/releases/download/v0.1.0/Cue-0.1.0-media-sources.tar.gz
(
  cd "$work"
  echo '26effd71b6cfba174faeab2d83e34914d72ff7c609d53bb9a7e9bccc82bb1dae  inputs.tar.gz' | shasum -a 256 -c -
  mkdir "$sources"
  tar -xzf inputs.tar.gz --strip-components 1 -C "$sources"
  cd "$sources"
  shasum -a 256 -c SHA256SUMS --quiet
  sed -i '' "s/0\\.1\\.0/$version/g" README.md
)
cp scripts/{build-release-media.sh,prepare-mac-release.mjs} "$work/$sources/"
(
  cd "$work/$sources"
  find . -type f ! -path ./SHA256SUMS -print0 | xargs -0 shasum -a 256 > SHA256SUMS
  shasum -a 256 -c SHA256SUMS --quiet
  cd ..
  COPYFILE_DISABLE=1 tar -czf "$sources.tar.gz" "$sources"
)
scripts/build-release-media.sh "$work/$sources" "$work/tools"
