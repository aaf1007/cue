# Cue

Cue is a local video editor for short, vertical videos. The Mac app and browser Studio share the same timeline and renderer. Each keeps its own library.

## Cue Desktop for Apple silicon

[**Download Cue 0.1.0 for Mac**](https://github.com/aaf1007/cue/releases/download/v0.1.0/Cue-0.1.0-arm64-notarized.dmg) · 261 MB · Apple silicon · macOS 26 or later

Open the disk image, drag **Cue** into **Applications**, then open Cue from there. This preview is signed with Developer ID and notarized by Apple. If you downloaded the earlier 0.1.0 preview, replace it with this copy.

[Release notes](https://github.com/aaf1007/cue/releases/tag/v0.1.0) · [SHA-256 checksums](https://github.com/aaf1007/cue/releases/download/v0.1.0/SHA256SUMS-notarized.txt) · [Media tool sources](https://github.com/aaf1007/cue/releases/download/v0.1.0/Cue-0.1.0-media-sources.tar.gz)

The download matches [v0.1.0](https://github.com/aaf1007/cue/tree/v0.1.0). Reference matching, Script and Cover are available in newer source builds.

Open **Cue.app** and choose **New video**. Choose a project, add footage, then click **Edit manually** to open the timeline. Add a shot from the media bin, trim it and click **Export** to review the destination, name, quality and sound. The bundled player, renderer, fonts and media tools let you edit and export without an internet connection or an agent account.

- **One recording, several videos.** Select footage in **Library** and choose **New video** for each story. Each video gets its own timeline, versions, conversations and exports. **Edit timeline** and **Back to Agent** keep the same cut and undo history.
- **Find a moment.** Search available words, audition a passage and adjust the range before inserting it. English speech recognition requires Apple silicon and macOS 26 or later. The first transcription may download an Apple language model. You can always set times by hand. Optional text to speech uses [uv](https://docs.astral.sh/uv/) and separate voice downloads.
- **Draw on video.** Pause on a frame and choose **Draw** above the preview, or use **Overlays → Draw** in the timeline. Draw with the pen, stamp a star or click a stroke with the eraser. Use **Replay ink** to check the animation and **Done** to save. Double-click the drawing or its **Freehand** timeline block to revise it. Drag the block or its edges to adjust timing.
- **Reuse a look.** Customize a starter in **Styles** and save a personal copy. A drawing can be bound to different caption words. If a word disappears, repair the drawing or remove it before export.
- **Keep footage private.** A mask protects the source across videos in that project. Cue hides automatic posters and prevents sending frames or spoken words from that recording. Select just that recording in Library for **Search words locally**. This opens a text-only search. An uncovered use in another cut needs repair before export. Check older MP4s separately. A new mask cannot change an existing file.

### Mac updates

Cue 0.1.0 needs one manual upgrade. When the first update-enabled release is available, quit Cue and drag the new app into Applications to replace your copy.

After that, Cue checks GitHub 30 seconds after launch and every six hours while open. It downloads eligible updates in the background. Quit normally to install an update, then reopen Cue. Your library stays in place. Checks send no filenames, footage or chat content.

Choose **Cue → Check for Updates…** for a manual check. Uncheck **Cue → Automatically Download Updates** to stop future background checks and downloads. Preview builds also receive prereleases. Local development builds skip updates.

### Optional chat

Sign in to Claude Code or Codex on your Mac. If Cue doesn’t see the account, choose **Settings → Agent → Check again**. Requests use the account for the selected provider.

Add your recordings, describe what you want and choose **Create video and send** with your agent. In an open chat, **Enter** or the arrow sends immediately. **Shift+Enter** adds a line. You can draft the next message while Cue works. Opening an old draft never sends it.

Try “Can you make me a day-in-my-life video?” or choose **Make a first cut**. You can play the result, change it or **Undo**. If a previous chat only gave advice on a first cut, **Make this cut** reuses your message.

Ask for more changes in the same chat, even with nothing selected. A question such as “Where could I cut faster?” leaves the timeline alone. Say “Preview a shorter opening” to see it before applying. Cue also asks you to review changes such as removing shots, adding drawings or matching a reference.

Open **Message context** with the sliders next to Send to change what goes with your message or see the exact outgoing text and images. **Clip list** includes selected recordings by number and duration, style settings and any shot times picked on your Mac. **Timeline** also includes current edits and your selection. Protected recordings and the chosen style reference stay out of the clip list. If the provider returns only tips for a simple first cut, Cue can assemble a rough cut locally.

**Recent chat** lets a follow-up use up to three ordinary text exchanges from this conversation with the same model and footage. Uncheck it to send without that context. Messages with attachments, notes, a selected range or a reference are excluded from automatic follow-ups. Start a **New chat** for a fresh conversation.

**Still frames** and **Transcript** start off for each message. Choosing one also enables the corresponding switch under **Settings → Agent → Footage sharing**. The command-line tool may supply additional instructions. Stopping a request cannot recall information already sent.

### Match a finished video

In **New video**, add the main take first. Add any screen recordings and B-roll as extra footage. Use **Match a finished video…** for the example. On an existing video, open **Studio → Match**. Cue can build a preview on this Mac without signing in to a provider.

- **Keep my cuts** starts on. It locks the order, timing, speed and camera audio of your shots. A new edit starts from the first recording in full. With the lock off, a local first cut uses all selected recordings in order. Cue can shorten shot ends where the attached captions, sounds and visuals allow it. The opening shot of a montage never sets the length of an entire talking take.
- Pick color, camera moves, transitions, captions, titles or punch-ins. **Silent inserts** uses additional selected footage. Screen recordings with “screen” or “display” in the name appear as an inset. Other clips fill the frame. Review these choices in **Script**.
- On a long talking take, **Punch-ins** repeat the timing of a shorter example and follow nearby caption starts. The take and its audio play once. Scrub the aligned tracks to compare the result with the muted example. **Apply match** makes one undoable edit. **Save style** stores your selected settings, per-shot timing, looks and text measurements locally so a future video can use them without the file.
- **Studio → Script** opens existing timed captions. On supported Macs, transcribe locally to add captions to a take. Select a line to jump to it, mark it in the editor or place a visual over it. Review changes before applying.
- **Studio → Cover** suggests four frames across the edit, favoring clear faces where Vision can detect them. You can select another frame, change the headline and layout, and check the crop in a sample profile grid. Cue hides the timeline’s titles and captions for the cover. Save separate 1080 × 1920 portrait and 1080 × 1350 feed PNGs. Cover edits leave the video unchanged.

#### How visuals travel with a shot

In `edit.json`, a clip can have a `visuals` array. Each entry has a `kind` of `punch`, `screen` or `broll`. Its `from` and `frames` are whole output frames relative to the clip. Keep these intervals sorted and non-overlapping. The end frame is exclusive. Screen and B-roll inserts also have `src` for a selected recording and `in` in source seconds. They play silently at normal speed. All visuals move with the host clip. Splits and trims adjust their windows and insert offsets. Only generated visuals have `auto: true`, so matching again can replace those while preserving manual edits. A recording protected by privacy masks cannot be used as an insert.

#### Ask the agent for a match

1. In an empty Agent chat, choose **Match a video**, or write what to match. For example, “Copy the pacing and caption placement. Keep my footage, words and colors.”
2. Open **Message context** if it isn’t already expanded and leave **Clip list** or **Timeline** checked. Under **Style reference, notes and history**, choose a video from this project or click **Import video…**. The file stays in the project’s Library. Cue excludes it from the footage, audio and transcripts the agent can use in this request.
3. Check the estimated shots and median shot length. Cue also looks for colors, smooth camera moves, dissolves, dips to black or white and recurring centered captions. It measures these on your Mac. Turn on **Reference stills** to share up to six images, which can show faces and words. Leave it off to share just the measurements from the example.
4. Review the proposed changes before applying them. Turn off **Keep my cuts** to ask for trims. With it on, Cue checks the complete proposed timeline for changes to your locked shots, including changes spread across several steps.

Finished videos give approximate results. Similar scenes, fast edits, complex motion and unusual text layouts can be missed. Cue can estimate caption placement, size and ink, but cannot recover the original font or filter settings from a finished file. Stills can help the agent suggest a closer font.

You can also pick a saved Cue edit for its shot effects, transitions, timing and text styling. To reuse styling inside the current cut, select a caption and ask “Copy this caption’s typography to the others. Keep their positions and animation.” No reference file is needed.

### Library, recovery and migration

The default Mac library is `~/Movies/Cue Desktop/videos`. **Settings → Storage** shows the location and lets you clear generated previews. The app profile also holds local conversations, drafts, preferences and personal styles.

To bring in an older project, save and close browser Studio, choose **Settings → Storage → Import a copy**, then select the folder containing `edit.json`. Review the import counts and any warnings before opening the copy. The original stays in place. Browser chats, drafts and preferences stay in the browser.

If a recording goes missing, relink the original in **Library**. Cue checks its contents. A recording already missing at import has no verified copy to compare against. Import a replacement and swap that shot manually. Removing unused footage moves the managed copy to the project's recovery folder. It still takes up disk space and can be restored from **Removed recordings**.

A failed save leaves your cut open for **Retry**. If the app offers a recovered draft or a saved version, check the video and review the mask warning before restoring. A damaged cut can lock its project because videos share protections. Other projects remain available.

### Back up before changing versions

1. Finish imports and exports, check the saved status, then quit Cue. Keep a copy of the current app.
2. In Finder, use **Go → Go to Folder** to copy both `~/Movies/Cue Desktop` and `~/Library/Application Support/Cue` into a dated backup. Keep them together. The second folder holds the app profile.
3. To roll back, quit Cue and move both newer folders aside together so later work survives. Copy both matching backup folders back to their original locations, then open the previous app. Check the projects and their footage before resuming edits.

Some older builds cannot read projects that track removed recordings or unverified missing originals. They can list the project as unavailable. Always roll back with the matching backup. Avoid mixing files across versions or editing Cue’s internal records.

### Build and check the Mac app

Use an Apple silicon Mac with Node.js 26, npm, Swift and the macOS 26 SDK. Dependency installation and a first build can download Electron and the pinned Chromium renderer. This command makes a local build with an ad hoc signature.

```sh
npm ci
npm run package:desktop
open dist/Cue-darwin-arm64/Cue.app
```

The following checks use temporary profiles and synthetic recordings. The agent check uses simulated providers. Close your development build before rebuilding the package.

```sh
npm run verify:desktop
# Repeat the cut and motion checks with a synthetic 4K HEVC recording.
# Check that the proxy keeps the source timestamps and the 30 fps export shows the right pictures upright.
npm run verify:desktop -- --camera
# Test a standalone copy by passing --app followed by its path.
# npm run verify:desktop -- --app "/path/to/Cue.app"
# Launch Services, simulated CLI discovery, and the eight-second manual practice export.
# Pass the path to a standalone Cue.app as the optional first argument.
node scripts/check-desktop-launch.mjs
node scripts/check-desktop-workspace.mjs
node scripts/check-desktop-removal.mjs
# Requires the US English Apple speech model to be installed already.
node scripts/check-desktop-speech.mjs
node scripts/check-desktop-creation.mjs
node scripts/check-desktop-agent.mjs --packaged --export-cuts
# Measure local edit planning and review, then check known cuts and transitions in generated MP4s.
node scripts/benchmark-agent.ts --video
# Reimport a five-shot Cue export and check the recovered timing, motion, transitions and captions.
npm run build:desktop
node scripts/check-reference-roundtrip.mjs
# Check local match, style saving, silent inserts, PNGs and the exported video and audio.
node scripts/check-edit-studio.mjs
node scripts/check-desktop-isolation.mjs --packaged
node scripts/check-desktop-isolation.mjs --packaged --migrated
node scripts/check-desktop-corrections.mjs --packaged
node scripts/check-desktop-recovery.mjs
# Test a version change using two different builds that support isolated profiles.
# node scripts/check-desktop-upgrade.mjs --previous "/path/to/older/Cue.app"
node scripts/check-desktop-fidelity.mjs --packaged
node scripts/check-offline-render.mjs
```

The last check restricts the packaged server and its helpers to loopback traffic and checks a still and an MP4 after restarting. It does not launch the Mac window. For an end-to-end offline run, use `npm run verify:desktop -- --offline` on a disconnected Mac. It checks network interfaces before and after the run.

### Prepare a Mac disk image

The disk image uses standalone FFmpeg 9.0.2 tools built from source for imports and preview generation. Remotion uses a separate patched FFmpeg n7.1 for export. Both builds are GPL v2 or later. The local `package:desktop` build uses the pinned @seankit tools until the release step replaces them in a separate copy.

To test the packaging steps, start with `npm run package:desktop` above. Download the [media source archive](https://github.com/aaf1007/cue/releases/download/v0.1.0/Cue-0.1.0-media-sources.tar.gz) for this version. Extract it beside the checkout. Use pkg-config, Meson, Ninja and dmgbuild 2.0.0. The commands below create fresh directories. The local rehearsal requires no signing identity and is for testing only.

```sh
sources=../Cue-0.1.0-media-sources
(cd "$sources" && shasum -a 256 -c SHA256SUMS)
scripts/build-release-media.sh "$sources" dist/media-tools
node scripts/prepare-mac-release.mjs "$sources" dist/media-tools dist/preview --local
npm run verify:desktop -- --app "$PWD/dist/preview/Cue.app"
node scripts/make-mac-dmg.mjs dist/preview/Cue.app dist/preview --local
```

Local test images end in `-local.dmg`. Keep these off GitHub. For distribution, use a fresh output directory and pass the Developer ID Application identity’s SHA-1 fingerprint in place of `--local` in both commands. [Notarize and staple](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution) the app before creating the disk image, then notarize and staple the image.

Before uploading, run `scripts/check-mac-release.sh /path/to/Cue.dmg --update-zip`. It verifies both signatures, the signing team, the app version, both stapled tickets and Gatekeeper acceptance. It then archives the app from the disk image and checks the unpacked copy against the runtime’s signing requirement. Run the check without `--update-zip` on a fresh installer download. Test first launch, manual import, restart and offline export from an installed copy. Keep signing credentials out of the repository and the release assets.

#### Publish an update

1. Before building, increase the package version using three numbers, for example `0.1.1`. Keep the bundle ID and Developer ID team unchanged. For a GitHub prerelease, append `--preview` to the signed `prepare-mac-release.mjs` command. Stable builds only accept stable releases.
2. Create a draft GitHub release with the matching tag, for example `v0.1.1`. Upload the verified `Cue-0.1.1-arm64.zip` alongside the DMG, media sources and checksums. Include the ZIP in the checksums. Keep its exact name. Select **Set as a pre-release** for preview builds.
3. Publish when all assets are present. Cue reads the public GitHub release list and passes the ZIP URL, size and SHA-256 digest to the Mac updater. Check the upgrade from a previous update-enabled installation, including the version after reopening. A push or merge alone leaves installed copies unchanged.

The app includes notices under `Contents/Resources/app/licenses` and `Contents/Resources/app/browser`. Before redistributing, review [Remotion eligibility](https://www.remotion.dev/docs/license/faq), [terms for video creation tools](https://www.remotion.dev/docs/license/pricing), [FFmpeg distribution guidance](https://ffmpeg.org/legal.html), codec rights and the [Electron security checklist](https://www.electronjs.org/docs/latest/tutorial/security). Keep the corresponding media sources and checksums available with the download.

### Measuring preview performance

After packaging, run `node scripts/benchmark-desktop.mjs` to time ten pairs of fresh and reused profiles. Run `node scripts/check-desktop-playback.mjs --packaged --compare-browser` to compare the Mac app with browser Studio on a generated 42-minute 1080p recording. Append `--4k` for a 90-second 4K source or `--smoke` for a quick check.

Both players use the same production client build, cut and proxy. The Mac runs first. The browser test launches headless Chrome and an isolated Studio server, which both count toward its memory total. OS caches stay warm. Capturing frames adds overhead and can miss pictures. A second pass with capture off measures the player clock and decoder counters. Audio timing is sampled inside the player with muted output.

Keep the Cue window visible through both passes. macOS can stop painting a covered or minimized window while the media clock advances. Each phase reports any `hidden` intervals in milliseconds from its start. The scores include those intervals. Repeat an interrupted run to measure visible playback.

## Browser Studio

The instructions below cover the browser version. Start on **Home** with your clips and a sentence about the video, or open a project. In the editor your footage is on the left, the video in the middle, the assistant on the right and the timeline below. Selecting a clip, a text or a sound shows its properties in the assistant's place, and **Settings** has a light and a dark theme.

### Run browser Studio locally

The tested setup is macOS, Node.js 26, npm, Google Chrome, FFmpeg and ffprobe. Chrome is used for MP4 export and the browser checks. Set `STUDIO_CHROME` if Chrome is installed at a different path.

Some features need more. Backgrounds, pictures and the QR code need macOS 14 and Apple's command line tools (`xcode-select --install`). Auto captions and dictation need those tools, macOS 26 and Apple silicon. Text to speech needs [uv](https://docs.astral.sh/uv/) (`brew install uv`).

```sh
npm ci
npm run studio
```

Open [Studio on this Mac](http://127.0.0.1:4317). The terminal prints the local library path. A fresh checkout uses `~/Movies/Cue/videos` on macOS or `~/Videos/Cue/videos` on other systems. An existing installation named `studio` next to a `videos` folder continues using that folder. To use another library, set `STUDIO_REPO` to the folder containing `videos` and choose another `STUDIO_PORT`.

## Try a practice project

You can learn the editor without any footage. After `npm ci`, start the demo and open the address it prints.

```sh
npm run demo
```

1. Press **Space** to play the short cut.
2. Trim a shot, double-click the title to reword it, and mute a clip. Undo each change.
3. Open **Media** and add **ripples**, the one recording the cut leaves out.
4. Click the clock next to **Export**, compare the earlier cut and restore it. Undo brings yours back.
5. Choose **Export**.

Each run makes a new project in a temporary folder and leaves your own library alone. Chat is simulated and calls no model. Your system may clear the temporary folder, so copy any export you want to keep to another folder outside this checkout. The terminal prints where to find it.

## Start from your clips

1. On **Home**, drop your recordings on the card and say what the video should be: its length, its mood, how it opens.
2. Choose **Edit my video**. Studio makes a project, copies the recordings in, opens the editor and asks the assistant for a first cut.
3. The cut lands on the timeline. **Undo this turn** in Chat takes it off again.

In browser Studio, **Send frames** is on for a first cut. It sends up to 40 small stills of your recordings, so the shots are picked by what they show. Turn it off to send only file names and lengths. This needs a signed-in assistant, as **Chat** below explains. To start without one, make an empty project and build the cut yourself.

## Make a cut by hand

1. On **Home**, choose **New project**, or open the project menu at the top left of the editor and choose it there. Give it a name. The name is its folder's and stays.
2. Use **Media** to import or drop recordings. Studio copies the files into the project. Choose a recording to preview it, mark **I** and **O**, then insert it. The **+** shortcut inserts up to 2.5 seconds. Select a timeline shot first to insert after it or to replace it while keeping its length.
3. Drag shots to reorder them or pull the edges to trim. **Space** plays or pauses, **S** splits, and **T** adds text at the playhead. **[** and **]** start and end the selected text or sound there. Double-click text on the preview to type. Drag it to move it. The buttons beside the video open the selected item's properties, such as **Speed**, **Audio** and **Timing**. In a window narrower than 900 pixels they are under a **Properties** tab.
4. To blend one shot into the next, open **Transitions** on the left. It names the cut nearest the playhead, such as *Shot 3 → 4*. Point at a tile to see what it does and click it to use it. Studio then plays that cut once. Set its length there, and its direction if it has one, or choose **Apply to all**. A marker on the timeline shows each cut that has one. Click the marker to change it, or press **Delete** then to remove it. The next shot starts on its cut as before and plays under the transition, so the video keeps its length.
5. To change how a text comes on and goes, select it and choose **Animation** beside the video. **In** is how it arrives, **Out** how it leaves. Point at a tile to see what it does and click it to use it. Studio then plays that part once. **Auto** is what the video's text style does by itself. **Shake** trembles the text for as long as it shows. The button under it gives the other texts of its kind the same animation. A popup only opens and closes its own way.
6. Click a waveform, or select a clip and choose **Audio** beside the video. Set the volume and fades there. The speaker above the timeline affects monitoring only. Muting a clip affects export.
7. To add a sound effect, open **Sounds** on the left. Press a tile to hear it, and its **+** to put it at the playhead. **Import sound** adds an MP3, PCM WAV or AAC M4A of your own, up to 10 minutes long. Each sound gets a block under the shots. Drag it to move it and pull its edges to trim it. It moves with the shot it starts on. Select it to set its volume, fades, start and length. Sound effects play in the preview and go into the MP4. Studio makes its built-in ones itself, so there is no licence to check.
8. To add music, open **Sounds**, then **Music**, and choose **Import music**. Studio copies one MP3, PCM WAV or AAC M4A into the project's `music` folder. Set where the music starts, its volume and its fades. It plays from the start of the cut with the camera audio and stops at its own end or the end of the cut, without looping. By default you hear it only in the preview, to time the cut to a song you add later in Instagram. Turn on **Include music in MP4** to mix it into the export. Choosing another file turns this off again. **Mute music** silences it in both the preview and the MP4. **Remove** takes it out of the cut and deletes neither your file nor the copy.
9. **Export** saves a timestamped MP4 in the project's `out` folder. You can keep editing, switch projects or reload the page while Studio runs. The export uses the cut you started with. Return to the project for progress, **Open MP4** and **Download**. **Past exports**, in the menu beside **Export**, lists the finished ones, and Home and the project menu link to the last of them. The MP4 carries the camera audio and the sound effects, and the soundtrack only when **Include music in MP4** is on. If included music or a sound is missing, the export stops and says so. Missing preview-only music doesn't stop it. Mixes made in other apps are separate.

Edits autosave locally to `edit.json`, including after a pause while typing on the video. Click the clock next to **Export** to browse earlier cuts. Each entry describes what changed at that save and previews the affected shot or caption. Compare it with the current cut, then choose **Restore version**. One Undo brings back the previous cut. Studio keeps up to 60 edit files in `.studio/history`. They refer to your original recordings, so keep those files in place.

## Captions, voices, effects and pictures

Unless a line says otherwise, these run on your Mac and upload nothing.

- **Auto captions** (in **Captions**) writes down what is said in the shots and voiceovers. Choose short lines, the spoken word highlighted, words that build up, or one word at a time. Running it again replaces only the captions it made, your changes to their words included.
- **Voiceover** (in **Sounds**) records you over the cut from the playhead, with the cut playing silently.
- **Text to speech** (in **Sounds**) reads what you type in one of 28 voices. The voices are a 206 MB download that starts when you ask for it.
- **Effects** has colors, camera moves and layers such as grain, a vignette or cinema bars, for one shot or for all of them. A shot has one color, one move and any number of layers. A recipe sets several at once.
- **Background**, in a clip's properties, blurs, darkens or removes the color of the room behind a person, or replaces it with a plain color. A text can go **Behind the person** too. The first time takes a while, because Studio finds the person in every frame of the recording.
- **Overlays** has cards such as a checklist, a receipt, a rating and a hand-drawn arrow. Drag one to move it, pull a corner to size it and use the handle under it to turn it.
- **Images** puts your own pictures on the video, with a border or with their background cut away. **Search** looks through Wikimedia Commons, which gets your search words and nothing else. Each picture has its own license, and Studio keeps the credit for your post. **AI** sends your description to the Codex you are signed in to and uses its image quota.
- **Comments** (**C**) are notes on a moment or a place in the picture. They stay with their clip and are never in the video. The assistant reads the open ones and resolves those it acts on.

## Share an export

In browser Studio, **Share**, beside **Export**, has three ways to pass on a finished MP4.

- **Send to a phone** shows a QR code. A phone on the same Wi-Fi can then watch and save the video. Anyone on that network who has the link can too, so don't use it on a public one. It stops after an hour, when you choose **Stop sharing**, or when Studio stops. If macOS asks whether Node may accept incoming connections, allow it.
- **AirDrop, Messages…** opens the Mac's share sheet, in browsers that have it.
- **Show in Finder** shows the file.

There is no link for people outside your network. That would mean uploading the video.

## Browser chat

Sign in to the Claude Code or Codex CLI locally to use that provider. Manual editing works without a model. Choose a model, effort and role under the message box. The microphone writes down what you say on your Mac.

Ask for an edit to change the timeline directly. Ask a question to get feedback or say “Preview” to compare a proposed edit with the current version. **Team review** makes two read-only calls with the chosen model, one for pacing and one for typography.

Each request includes the message, recent conversation, and the current project’s edit, notes, file names and durations. The **+** beside the message box is **Send frames**, which opts a single message into sharing up to 18 small stills of the cut. It is already on for a first cut, unless you turned it off. Studio skips recordings with blur masks in the current cut. Check your material before sharing. No audio or complete recordings go to the chat provider.

The local browser keeps project conversations and drafts. The pencil at the top of Chat starts a new conversation, and the menu beside it opens earlier ones. Timeline pointers mark selections sent for review or items identified in a reply. Use **Undo this turn** to restore an earlier cut. If later edits would also be undone, Studio asks first.

## Checks

```sh
npm run typecheck
npm test
npm run verify:editor
npm run check:timeline
npm run check:source-tree
npm run check:history
```

`npm run check:texts -- --synthetic` needs no recordings, library or sign-in and works from a fresh checkout. It runs the text migration checks in memory and on a generated sample project and history in a temporary folder, then deletes that folder. It rejects `--videos` and `--history`, which name a real library.

`npm run verify:editor` starts a temporary server with its own library, generated video and simulated chat. It exercises the Home page, first import, direct edits, previews, undo, audio controls, transitions, text animations, sound effects, effects, backgrounds, overlays, pictures, comments, sharing and layouts in Chrome, then exports MP4s and measures their sound. On macOS 26 it also tests captions, voiceovers and dictation with a made-up voice. It needs no recordings or model sign-in. Add `-- --keep` to keep the test library and screenshots. A failed run keeps them for diagnosis.

Run `npm run verify:editor -- --compare-frames` to compare the preview with rendered frames in Chrome. The check generates 15 projects in the temporary library and covers all six text styles, custom fonts and captions held across cuts. Cue loads the same bundled fonts in preview and export, including when offline.

The source check reads the Git index and rejects unexpected files, binary data and embedded media. The repository is for editor source only. Leave recordings, project files, credentials, caches and rendered output outside Git.

`npm run check:history` checks every tree reachable from HEAD, including files removed by a later commit. To run this check automatically on every branch or tag you push, install the local hook in a fresh clone with no other pre-push hook.

```sh
install -m 755 scripts/protect-push.sh "$(git rev-parse --git-path hooks)/pre-push"
```
