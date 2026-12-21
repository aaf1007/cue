#!/bin/sh
# Makes a sandbox for trying a copy of Studio without touching the live videos/.
#   <dir>/videos                     copy of videos/: footage as APFS clones (free until a file
#                                    changes), the JSON files copied plainly (see copy below)
#   <dir>/videos/parity-black-<look> a black clip with one text of every kind, one project per look
#   <dir>/videos/parity-extra-<look> popups, clips' own titles and lines held across a cut, per look
#   <dir>/videos/looks-black-<look>  v2 texts with their own place, size, font and colours (bold, serif, pixel)
#   <dir>/CLAUDE.md                  copy of the repo's CLAUDE.md
#   <dir>/studio-v1                  frozen clone of the v1 studio/, which renders the "before" stills;
#                                    its own paths resolve to <dir>/videos
#   <dir>/.state                     chat state for a Studio started with STUDIO_STATE=<dir>/.state
# Usage: scripts/sandbox.sh <dir>    Re-running only fills in what's missing.
# Start Studio on it: STUDIO_PORT=4318 STUDIO_CHAT_STUB=1 STUDIO_REPO=<dir> STUDIO_STATE=<dir>/.state npm run studio
# (STUDIO_CHAT_STUB=1: the chat gives a test reply and never calls Claude; a real chat would read the
# sandbox's copy of the repo CLAUDE.md, which still describes the old fields)
set -eu
# /bin/pwd -P, not the shell's own pwd: sh's keeps the case a path was typed in and the
# /System/Volumes/Data spelling, so the same folder could be spelled two ways below.
here=$(cd "$(dirname "$0")/.." && /bin/pwd -P)
repo=$(cd "$here/.." && /bin/pwd -P)
dir=${1:?usage: scripts/sandbox.sh <dir>}
# Where <dir> really is (symlinks, case and firmlinks resolved), checked before anything is made. Its
# parent must exist.
parent=$(cd "$(dirname "$dir")" 2>/dev/null && /bin/pwd -P) || { echo "refusing: $(dirname "$dir") does not exist" >&2; exit 1; }
dir="$parent/$(basename "$dir")"
if [ -d "$dir" ]; then dir=$(cd "$dir" && /bin/pwd -P); fi
case "$dir/" in "$repo"/*) echo "refusing: $dir is inside the repo; use a folder outside it" >&2; exit 1 ;; esac
# A part of <dir> that is already there may be a link, and the writes below would follow it (videos/
# linked to the live one would get the test projects; .state the chat state): each must resolve
# outside the repo too.
for x in videos assets studio-v1 .state; do
  if [ -e "$dir/$x" ] || [ -L "$dir/$x" ]; then
    real=$(cd "$dir/$x" 2>/dev/null && /bin/pwd -P) || { echo "refusing: $dir/$x is not a folder" >&2; exit 1; }
    case "$real/" in "$repo"/*) echo "refusing: $dir/$x leads to $real, inside the repo" >&2; exit 1 ;; esac
  fi
done
mkdir -p "$dir"

# An APFS clone (cp -c) is a file-system event on the original, and the live Studio's watchers act on
# events: on a project's edit.json (or ideas.json) the server writes a history snapshot into the real
# videos/, on a source file Vite reloads the open editor. So only what nothing watches is cloned
# (footage, node_modules); JSON and source files are copied plainly, which leaves the original alone.
# A link stays a link (-P), except a link to a folder, which isn't copied: Studio writing through it
# would write into the real folder. Each copy is made in <name>.part and renamed when complete, so a
# copy that stopped half way (a file gone mid-copy) is made again on the next run. The file lists are
# made first, so a find error (a folder it can't read) stops the run instead of leaving that folder
# out of a copy that then says it's ready.
if [ ! -e "$dir/videos" ]; then
  part="$dir/videos.part"
  rm -rf "$part" "$part.dirs" "$part.files"
  (cd "$repo/videos" && find . -type d) > "$part.dirs"
  (cd "$repo/videos" && find . ! -type d) > "$part.files"
  while IFS= read -r d; do mkdir -p "$part/$d"; done < "$part.dirs"
  while IFS= read -r f; do
    if [ -L "$repo/videos/$f" ] && [ -d "$repo/videos/$f" ]; then
      echo "not copied: videos/${f#./} is a link to a folder" >&2
      continue
    fi
    case "$f" in
      *.json) cp "$repo/videos/$f" "$part/$f" ;;
      *) cp -cP "$repo/videos/$f" "$part/$f" ;;
    esac
  done < "$part.files"
  rm -f "$part.dirs" "$part.files"
  mv "$part" "$dir/videos"
fi
[ -e "$dir/CLAUDE.md" ] || cp "$repo/CLAUDE.md" "$dir/CLAUDE.md"
mkdir -p "$dir/.state"

if [ ! -e "$dir/studio-v1" ]; then
  v1=${STUDIO_V1:-$repo/studio}
  # v2's types.ts keeps the v1 shape too, so the v1 Studio is the one without shared/texts.ts
  if ! grep -q 'version: 1;' "$v1/shared/types.ts" || [ -e "$v1/shared/texts.ts" ]; then
    echo "$v1 is not the v1 Studio; set STUDIO_V1 to a copy of it (e.g. studio-v1-<date>)" >&2
    exit 1
  fi
  # Its sources copied plainly (the live Vite watches them), node_modules cloned; no chat state.
  part="$dir/studio-v1.part"
  rm -rf "$part" "$part.dirs" "$part.files"
  (cd "$v1" && find . \( -path ./node_modules -o -path ./.state \) -prune -o -type d -print) > "$part.dirs"
  (cd "$v1" && find . \( -path ./node_modules -o -path ./.state \) -prune -o ! -type d -print) > "$part.files"
  while IFS= read -r d; do mkdir -p "$part/$d"; done < "$part.dirs"
  while IFS= read -r f; do cp -P "$v1/$f" "$part/$f"; done < "$part.files"
  rm -f "$part.dirs" "$part.files"
  if [ -e "$v1/node_modules" ]; then cp -cR "$v1/node_modules" "$part/node_modules"; fi
  rm -rf "$part/.state"
  mv "$part" "$dir/studio-v1"
fi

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
echo "sandbox ready: $dir"
