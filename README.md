# Cue

A local video editor for social posts. Use **Conversation** to work with the assistant next to a portrait preview. Use **Timeline** for footage, text tracks, clip timing and camera audio. Both views share the same edit, playhead, selection and undo history.

## Run locally

The tested setup is macOS, Node.js 26, npm, Google Chrome, FFmpeg and ffprobe. Chrome is used for MP4 export and the browser checks. Set `STUDIO_CHROME` if Chrome is installed at a different path.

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
4. Click the clock next to **Saved**, compare the earlier cut and restore it. Undo brings yours back.
5. Open **Ideas** to see the linked shot list, then return to **Edit** and choose **Export**.

Each run makes a new project in a temporary folder and leaves your own library alone. Chat is simulated and calls no model. Your system may clear the temporary folder, so copy any export you want to keep to another folder outside this checkout. The terminal prints where to find it.

## Make a cut

1. Open the project picker, choose **+ New video**, and give it a name.
2. Use **Media** to import or drop recordings. Studio copies the files into the project. Choose a recording to preview it, mark **I** and **O**, then insert it. The **+** shortcut inserts up to 2.5 seconds. Select a timeline shot first to insert after it or to replace it while keeping its length.
3. Drag shots to reorder them or pull the edges to trim. **Space** plays or pauses, **S** splits, and **T** adds text at the playhead. Double-click text on the preview to type. Drag it to move it. Use **Properties** to adjust the selected item.
4. Click a waveform or the volume button above the preview to open **Properties → Audio**. Set the volume and fades there. Muting the preview affects monitoring only. Muting a clip affects export.
5. To add music, press **Escape** to clear the selection, then choose **Properties → Soundtrack → Import music**. Studio copies one MP3, PCM WAV or AAC M4A into the project's `music` folder. Set where the music starts, its volume and its fades. It plays from the start of the cut with the camera audio and stops at its own end or the end of the cut, without looping. By default you hear it only in the preview, to time the cut to a song you add later in Instagram. Turn on **Include music in MP4** to mix it into the export. Choosing another file turns this off again. **Mute music** silences it in both the preview and the MP4. **Remove** takes it out of the cut and deletes neither your file nor the copy.
6. **Export** saves a timestamped MP4 in the project's `out` folder. You can keep editing, switch projects or reload the page while Studio runs. The export uses the cut you started with. Return to the project for progress, **Open MP4** and **Download**. The project picker also links to the last completed export. The MP4 carries the camera audio, and the soundtrack only when **Include music in MP4** is on. If included music is missing, the export stops and says so. Missing preview-only music doesn't stop it. Mixes made in other apps are separate.

Edits autosave locally to `edit.json`, including after a pause while typing on the video. Click the clock next to **Saved** above the preview to browse earlier cuts. Each entry describes what changed at that save and previews the affected shot or caption. Compare it with the current cut, then choose **Restore version**. One Undo brings back the previous cut. Studio keeps up to 60 edit files in `.studio/history`. They refer to your original recordings, so keep those files in place.

## Chat

Sign in to the Claude Code or Codex CLI locally to use that provider. Manual editing works without a model. Select the model, role and edit policy in the composer.

- **Hybrid** applies small edits to the current selection. Review changes to the structure of the cut before applying them.
- **Review** stages all edits for approval. Preview the original and proposed versions at the same timecode.
- **Ask** gives advice only. **Team review** makes two read-only calls with the chosen model, one for pacing and one for typography.

Each request includes the message, recent conversation, and the current project’s edit, notes, file names and durations, or the Ideas board when that view is active. **Send frames** opts a single message into sharing up to 18 small stills. Studio skips recordings with blur masks in the current cut. Check your material before sharing. No audio or complete recordings go to the chat provider.

The local browser keeps project conversations and drafts. **New** saves the current conversation in **History**. Timeline pointers mark selections sent for review or items identified in a reply. Use **Undo this turn** to restore an earlier cut. If later edits would also be undone, Studio asks first.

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

`npm run verify:editor` starts a temporary server with its own library, generated video and simulated chat. It exercises the first import, Ideas board, edit approvals, undo, audio controls and layouts in Chrome, then exports an MP4 and measures the sound. It needs no recordings or model sign-in. Add `-- --keep` to keep the test library and screenshots. A failed run keeps them for diagnosis.

Run `npm run verify:editor -- --compare-frames` to compare the preview with rendered frames in Chrome. The check generates 15 projects in the temporary library and covers all six text styles, custom fonts and captions held across cuts. The fonts need an internet connection.

The source check reads the Git index and rejects unexpected files, binary data and embedded media. The repository is for editor source only. Leave recordings, project files, credentials, caches and rendered output outside Git.

`npm run check:history` checks every tree reachable from HEAD, including files removed by a later commit. To run this check automatically on every branch or tag you push, install the local hook in a fresh clone with no other pre-push hook.

```sh
install -m 755 scripts/protect-push.sh "$(git rev-parse --git-path hooks)/pre-push"
```
