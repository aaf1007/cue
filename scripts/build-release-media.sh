#!/bin/sh
# Rebuild the standalone media tools shipped in the Apple silicon download.
# Supply the extracted Cue media sources and a new output directory.
set -eu
if [ "$#" -ne 2 ] || [ "$(uname -ms)" != 'Darwin arm64' ]; then
  echo "Usage on Apple silicon: $0 <media sources> <new output directory>" >&2
  exit 2
fi
sources=$(cd "$1" && pwd -P)
# https://ffmpeg.org/releases/
# https://code.videolan.org/videolan/x264/-/archive/b35605ace3ddf7c1a5d67a2eb553f034aef41d55/
# https://downloads.videolan.org/pub/videolan/dav1d/1.5.5/
(cd "$sources" && shasum -a 256 -c - <<'CHECKSUMS'
8c3850283eb25fa026482078a04051e0be17347b09ef81a0849bec15a96e002e  ffmpeg-9.0.2.tar.xz
cd71a7515b0e9a012e1ac9b1f8415bebcaf6fc97d4db32286642ac4c0fbe24f9  x264-b35605ace3ddf7c1a5d67a2eb553f034aef41d55.tar.gz
ca96b1d0ba3f01f55de7231d775892b64994ba061aaeeaaa4f662a390b3abf9e  dav1d-1.5.5.tar.xz
CHECKSUMS
)
for tool in clang make pkg-config meson ninja; do command -v "$tool" >/dev/null; done
mkdir "$2"
output=$(cd "$2" && pwd -P)
work=$(mktemp -d /private/tmp/cue-ffmpeg.XXXXXXXX)
trap 'rm -rf "$work"' EXIT
cd "$work"
prefix="$work/prefix"
export MACOSX_DEPLOYMENT_TARGET=26.0 PKG_CONFIG_LIBDIR="$prefix/lib/pkgconfig" PKG_CONFIG_PATH=''
tar xf "$sources/x264-b35605ace3ddf7c1a5d67a2eb553f034aef41d55.tar.gz"
(
  cd x264-b35605ace3ddf7c1a5d67a2eb553f034aef41d55
  ./configure --prefix="$prefix" --enable-static --disable-cli --disable-opencl --enable-pic
  make -j6
  make install
)
tar xf "$sources/dav1d-1.5.5.tar.xz"
meson setup dav-build dav1d-1.5.5 --prefix "$prefix" --libdir lib --default-library=static \
  --buildtype=release -Denable_tools=false -Denable_tests=false
ninja -C dav-build -j6 install
tar xf "$sources/ffmpeg-9.0.2.tar.xz"
cd ffmpeg-9.0.2
./configure --disable-autodetect --pkg-config-flags=--static --enable-gpl --enable-libx264 \
  --enable-libdav1d --enable-audiotoolbox --enable-videotoolbox --enable-zlib --enable-bzlib \
  --enable-iconv --extra-libs=-liconv --enable-static --disable-shared --disable-debug --disable-network \
  --disable-ffplay --disable-doc
make -j6 ffmpeg ffprobe
for tool in ffmpeg ffprobe; do
  otool -L "$tool" | awk 'NR > 1 && $1 !~ /^\/(usr\/lib|System\/Library)\// {print "External dependency: " $1; exit 1}'
  "./$tool" -version
done
cp ffmpeg ffprobe "$output/"
cp COPYING.GPLv2 "$output/FFmpeg-LICENSE"
cp ../x264-b35605ace3ddf7c1a5d67a2eb553f034aef41d55/COPYING "$output/x264-LICENSE"
cp ../dav1d-1.5.5/COPYING "$output/dav1d-LICENSE"
