# Cue

A local video editor for social posts. Start on **Home** with your clips and a sentence about the video, or open a project. In the editor your footage is on the left, the video in the middle, the assistant on the right and the timeline below. Selecting a clip, a text or a sound shows its properties in the assistant's place, and **Settings** has a light and a dark theme.

## Run locally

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

**Send frames** is on for a first cut. It sends up to 40 small stills of your recordings, so the shots are picked by what they show. Turn it off to send only file names and lengths. This needs a signed-in assistant, as **Chat** below explains. To start without one, make an empty project and build the cut yourself.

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

**Share**, beside **Export**, has three ways to pass on a finished MP4.

- **Send to a phone** shows a QR code. A phone on the same Wi-Fi can then watch and save the video. Anyone on that network who has the link can too, so don't use it on a public one. It stops after an hour, when you choose **Stop sharing**, or when Studio stops. If macOS asks whether Node may accept incoming connections, allow it.
- **AirDrop, Messages…** opens the Mac's share sheet, in browsers that have it.
- **Show in Finder** shows the file.

There is no link for people outside your network. That would mean uploading the video.

## Chat

Sign in to the Claude Code or Codex CLI locally to use that provider. Manual editing works without a model. The controls under the message box set how edits are applied and who answers: the model, its effort and its role. The microphone there writes down what you say, on your Mac.

- **Apply small edits** applies small changes to the current selection. Review changes to the structure of the cut before applying them.
- **Ask first** stages all edits for approval. Preview the original and proposed versions at the same timecode.
- **Advice only** changes nothing in the cut. The **Team review** role makes two read-only calls with the chosen model, one for pacing and one for typography.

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

`npm run verify:editor` starts a temporary server with its own library, generated video and simulated chat. It exercises the Home page, first import, edit approvals, undo, audio controls, transitions, text animations, sound effects, effects, backgrounds, overlays, pictures, comments, sharing and layouts in Chrome, then exports MP4s and measures their sound. On macOS 26 it also tests captions, voiceovers and dictation with a made-up voice. It needs no recordings or model sign-in. Add `-- --keep` to keep the test library and screenshots. A failed run keeps them for diagnosis.

Run `npm run verify:editor -- --compare-frames` to compare the preview with rendered frames in Chrome. The check generates 15 projects in the temporary library and covers all six text styles, custom fonts and captions held across cuts. Cue loads the same bundled fonts in preview and export, including when offline.

The source check reads the Git index and rejects unexpected files, binary data and embedded media. The repository is for editor source only. Leave recordings, project files, credentials, caches and rendered output outside Git.

`npm run check:history` checks every tree reachable from HEAD, including files removed by a later commit. To run this check automatically on every branch or tag you push, install the local hook in a fresh clone with no other pre-push hook.

```sh
install -m 755 scripts/protect-push.sh "$(git rev-parse --git-path hooks)/pre-push"
```
