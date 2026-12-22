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

# The black clip and the parity and looks projects, shared with verify-editor's --compare-frames.
. "$here/scripts/sandbox-samples.sh"
echo "sandbox ready: $dir"
