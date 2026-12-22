# The generated test projects: parity-black, parity-extra and looks-black in $dir/videos, on a black clip
# in $dir/assets. It copies nothing from any library. Sourced, never run on its own: the caller checks
# $dir first (scripts/sandbox.sh for a sandbox, scripts/frame-samples.mjs for verify-editor's library).
case "${0##*/}" in sandbox-samples.sh) echo "refusing: use scripts/sandbox.sh <dir> or npm run verify:editor -- --compare-frames" >&2; exit 1 ;; esac
set -eu
: "${dir:?set dir to a checked sandbox folder}"

black="$dir/assets/black.mp4"
if [ ! -e "$black" ]; then
  mkdir -p "$dir/assets"
  # Made beside it and renamed when done: an ffmpeg stopped half way leaves no black.mp4 that the next
  # run would trust and clone into the test projects.
  ffmpeg -v error -y -f lavfi -i color=c=black:s=1080x1920:r=30:d=12 \
    -f lavfi -i anullsrc=channel_layout=stereo:sample_rate=48000 -t 12 \
    -c:v libx264 -pix_fmt yuv420p -g 15 -c:a aac -shortest -f mp4 "$black.part"
  mv "$black.part" "$black"
fi

for look in bold clean serif typewriter pixel handwritten; do
  p="$dir/videos/parity-black-$look"
  [ -e "$p/edit.json" ] && continue
  mkdir -p "$p/raw"
  cp -c "$black" "$p/raw/black.mp4"
  sed "s/__LOOK__/$look/" > "$p/edit.json" <<'JSON'
{
  "version": 1,
  "fps": 30,
  "width": 1080,
  "height": 1920,
  "style": "__LOOK__",
  "title": {"text": "a tuesday\nin december", "sub": "as a swe intern", "seconds": 2},
  "endCard": {"text": "follow for more!", "seconds": 1.5},
  "clips": [
    {"id": "k0", "src": "raw/black.mp4", "in": 0, "out": 2.4, "label": {"time": "8:00 am", "text": "under the title"}, "bubble": "hi"},
    {"id": "k1", "src": "raw/black.mp4", "in": 0, "out": 2, "label": {"time": "9:57 am", "text": "walking in"}},
    {"id": "k2", "src": "raw/black.mp4", "in": 0, "out": 4, "speed": 2, "caption": "the *rain* never stops"},
    {"id": "k3", "src": "raw/black.mp4", "in": 0, "out": 2, "bubble": "outfit check!"},
    {"id": "k4", "src": "raw/black.mp4", "in": 0, "out": 2.5, "bubble": "this one is long enough to wrap onto a second line"},
    {"id": "k5", "src": "raw/black.mp4", "in": 0, "out": 2, "caption": "walking in like i know what a kubernetes is and *nobody* asks"},
    {"id": "k6", "src": "raw/black.mp4", "in": 0, "out": 2, "label": {"time": "12:30 pm", "text": "lunch"}, "caption": "the *best* part", "bubble": "food!"},
    {"id": "k7", "src": "raw/black.mp4", "in": 0, "out": 2, "label": {"time": "3:15", "text": ""}},
    {"id": "k8", "src": "raw/black.mp4", "in": 0, "out": 3, "label": {"time": "6:02 pm", "text": "heading home"}, "caption": "cut by the *end card*", "bubble": "still here"}
  ],
  "notes": "Parity test project made by scripts/sandbox.sh: one text of every kind on a black clip."
}
JSON
done

# The live Studio's later additions, in every look (a project of their own, so the clips and frames
# ui-check uses in parity-black stay put): k1's popup runs past its clip; k1b holds k1's label and k1c
# k1b's caption (no new rise or pop); k2's own title starts under the opening title's end and pushes
# k3's words back with its own, k3's own title types a flag emoji; k4's popup has every field; k5's
# popup is too short to draw; the end card cuts k6's popup and k6's own title short.
for look in bold clean serif typewriter pixel handwritten; do
  p="$dir/videos/parity-extra-$look"
  [ -e "$p/edit.json" ] && continue
  mkdir -p "$p/raw"
  cp -c "$black" "$p/raw/black.mp4"
  sed "s/__LOOK__/$look/" > "$p/edit.json" <<'JSON'
{
  "version": 1,
  "fps": 30,
  "width": 1080,
  "height": 1920,
  "style": "__LOOK__",
  "title": {"text": "day in\nmy life", "sub": "as a swe intern", "seconds": 1.2},
  "endCard": {"text": "follow for more!", "seconds": 1.5},
  "clips": [
    {"id": "k0", "src": "raw/black.mp4", "in": 0, "out": 0.8, "label": {"time": "8:00 am", "text": "wake up"}},
    {"id": "k1", "src": "raw/black.mp4", "in": 0, "out": 2, "label": {"time": "9:57 am", "text": "walking in"}, "popup": {"text": "concert tonight :)"}},
    {"id": "k1b", "src": "raw/black.mp4", "in": 0, "out": 1.5, "label": {"time": "9:57 am", "text": "walking in"}, "caption": "held *across* the cut"},
    {"id": "k1c", "src": "raw/black.mp4", "in": 0, "out": 1.5, "caption": "held *across* the cut", "bubble": "pop"},
    {"id": "k2", "src": "raw/black.mp4", "in": 0, "out": 1, "label": {"time": "12:00 pm", "text": "lunch"}, "title": {"text": "my 5-9", "sub": "after work", "seconds": 2.5}},
    {"id": "k3", "src": "raw/black.mp4", "in": 0, "out": 2.5, "speed": 1.25, "caption": "pushed back by k2's title", "bubble": "late", "title": {"text": "part two", "sub": "home 🇺🇸 now", "seconds": 1}},
    {"id": "k4", "src": "raw/black.mp4", "in": 0, "out": 2, "label": {"time": "6:30 pm", "text": "gym"}, "popup": {"text": "leg day :(", "title": "Reminder", "button": "OK", "at": 0.4, "seconds": 1.3, "y": 0.3}},
    {"id": "k5", "src": "raw/black.mp4", "in": 0, "out": 1, "caption": "short", "popup": {"text": "too quick", "at": 0.1, "seconds": 0.2}},
    {"id": "k6", "src": "raw/black.mp4", "in": 0, "out": 3, "label": {"time": "11:00 pm", "text": "bed"}, "popup": {"text": "cut short", "at": 1, "seconds": 2}, "title": {"text": "the end?", "seconds": 2.5}}
  ],
  "notes": "Parity test project made by scripts/sandbox.sh: popups, clip titles and held lines on a black clip."
}
JSON
done

# Texts with their own look (preview-check compares these too): every override, *stars* in every
# line, line breaks, a free text and a hidden one, a popup and a clip's own title moved and resized,
# and a caption held across a cut.
for look in bold serif pixel; do
  p="$dir/videos/looks-black-$look"
  [ -e "$p/edit.json" ] && continue
  mkdir -p "$p/raw"
  cp -c "$black" "$p/raw/black.mp4"
  sed "s/__LOOK__/$look/" > "$p/edit.json" <<'JSON'
{
  "version": 2,
  "fps": 30,
  "width": 1080,
  "height": 1920,
  "style": "__LOOK__",
  "clips": [
    {"id": "k0", "src": "raw/black.mp4", "in": 0, "out": 2.4},
    {"id": "k1", "src": "raw/black.mp4", "in": 0, "out": 2},
    {"id": "k2", "src": "raw/black.mp4", "in": 0, "out": 2},
    {"id": "k3", "src": "raw/black.mp4", "in": 0, "out": 2},
    {"id": "k4", "src": "raw/black.mp4", "in": 0, "out": 3},
    {"id": "k5", "src": "raw/black.mp4", "in": 0, "out": 2},
    {"id": "k6", "src": "raw/black.mp4", "in": 0, "out": 2}
  ],
  "texts": [
    {"id": "k1.label", "kind": "label", "clip": "k1", "time": "*9:57* am", "text": "walking *in*\nto work", "x": 0.1, "y": 0.3, "align": "left", "scale": 1.2, "font": "Courier Prime", "color": "#FFE14D", "highlight": "#FF6B6B"},
    {"id": "k2.caption", "kind": "caption", "clip": "k2", "text": "the *rain* never\nstops", "x": 0.9, "y": 0.6, "w": 0.5, "align": "right", "scale": 0.8, "font": "Inter"},
    {"id": "k2.hidden", "kind": "caption", "clip": "k2", "text": "never drawn", "hidden": true},
    {"id": "k3.bubble", "kind": "bubble", "clip": "k3", "text": "outfit *check!*", "x": 0.5, "y": 0.2, "scale": 1.4, "font": "Caveat"},
    {"id": "k4.label", "kind": "label", "clip": "k4", "time": "6:02 pm", "text": "heading home"},
    {"id": "k4.caption", "kind": "caption", "clip": "k4", "text": "a *very* long caption that wraps onto more lines than one", "y": 0.55, "w": 0.4, "highlight": "#00FF88"},
    {"id": "free", "kind": "caption", "start": 3, "dur": 2, "text": "free *text*", "y": 0.75, "color": "#9AD0FF"},
    {"id": "k5.caption", "kind": "caption", "clip": "k5", "text": "held *still*", "y": 0.7},
    {"id": "k6.caption", "kind": "caption", "clip": "k6", "text": "held *still*", "y": 0.7},
    {"id": "k2.popup", "kind": "popup", "clip": "k2", "start": 0.2, "dur": 1.6, "text": "free *pizza* in\nthe kitchen", "bar": "Heads up", "button": "Nice", "x": 0.45, "y": 0.35, "w": 0.6, "scale": 0.8, "font": "Inter", "color": "#203080"},
    {"id": "k5.title", "kind": "title", "clip": "k5", "start": 0.5, "dur": 1.5, "text": "my *5-9*", "sub": "after hours 🇺🇸", "y": 0.2, "scale": 0.7},
    {"id": "title", "kind": "title", "dur": 2.4, "text": "a *tuesday*\nin december", "sub": "as a *swe* intern", "x": 0.12, "y": 0.3, "scale": 0.9, "font": "Silkscreen"},
    {"id": "end", "kind": "end", "dur": 1.5, "text": "follow for *more!*", "y": 0.4, "scale": 1.1, "font": "Special Elite"}
  ],
  "notes": "Looks test project made by scripts/sandbox.sh: texts with their own place, size, font and colours."
}
JSON
done
