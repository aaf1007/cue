[![Cue — play the desktop launch film](https://github.com/aaf1007/cue/releases/download/pr-assets/Cue-halftone.png)](https://github.com/aaf1007/cue/releases/download/pr-assets/Cue-Desktop.mp4)

# Cue

**A video editor for Mac.** Describe a rough cut, choose the shots you want to keep, then fine-tune each frame on the timeline.

[**Download Cue for Mac**](https://github.com/aaf1007/cue/releases) · [Watch the launch film](#cut-by-feel) · [Build from source](#build-and-check-the-mac-app)

## Cue Desktop for Apple silicon

**macOS 26 or later** · Public beta · Apple silicon

Open [Releases](https://github.com/aaf1007/cue/releases) and download the `arm64.dmg` from the newest numbered beta. Quit Cue, open the disk image, and drag **Cue** into **Applications**. Choose **Replace** if prompted. Each numbered release includes checksums and sources for the bundled media tools.

On your first visit, choose the wave or sunset to finish a three-second practice edit. Click the pixel camera for a hint. Try **Postcard** in **Skills** to add handwritten titles, use **Direct** to zoom in, **Trim** a shot or **Draw** on a frame. You can play back your changes. Practice uses the included shots and leaves your library and installed Skills alone.

Choose **Connect my AI** or jump straight to setup from the first screen. Cue checks for Codex or Claude Code on your Mac. The sharing example lets you see what a still or transcript would add to a message. Nothing from either example goes to your provider.

Choose **Edit without AI** to cut footage, add captions, draw on a frame, and export locally. You can connect later in **Settings → General → Replay welcome tour**. If you already have projects, Cue opens your workspace and leaves the tour there for you.

<a href="https://github.com/aaf1007/cue/releases/download/pr-assets/Cue-edit.mp4">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://github.com/aaf1007/cue/releases/download/pr-assets/agent-dark.png">
    <img src="https://github.com/aaf1007/cue/releases/download/pr-assets/agent-light.png" alt="A six-shot surf diary in Cue, with the selected wave in the player and editing instructions beside it" width="100%">
  </picture>
</a>

## Make your first cut

1. **Add footage.** Choose **New video**, name your project, and drop in a few clips.
2. **Pick a starting point.** Choose **Show tracks** to edit by hand. With a connected agent, try **Quick draft** for a first pass or **Direct with me** to make choices as you go.
3. **Refine the timing.** Select a shot in the storyboard. Open **Show tracks** to trim it in place. **Back to Agent** keeps your selection and undo history.
4. **Export.** Choose MP4 or MOV, check the frame size and sound, and save a copy.

> “Open on the empty beach. Hold the first wave a little longer. End on the walk back to shore.”

![Selecting a shot in the storyboard and opening it on the timeline](https://github.com/aaf1007/cue/releases/download/pr-assets/Cue-edit.gif)

[Storyboard to timeline · 7 seconds](https://github.com/aaf1007/cue/releases/download/pr-assets/Cue-edit.mp4) &nbsp; · &nbsp; [Switch from dark to light · 6 seconds](https://github.com/aaf1007/cue/releases/download/pr-assets/Cue-appearance.mp4)

Choose **Settings → General → Appearance** for Light, Dark, or System. Your accent color stays the same when you switch.

## Cut by feel

[**Watch the launch film** · 7 seconds · 1080p60](https://github.com/aaf1007/cue/releases/download/pr-assets/Cue-Desktop.mp4)

Made with Cue’s motion layers and renderer. The film’s pixel landscapes inspired the desktop interface. The recordings above show the working app with sample footage and a scripted conversation.

## Guides

<details>
<summary><strong>Editing on Mac</strong> · Footage, privacy, directing, motion graphics, and backups</summary>

- **One recording, several videos.** Select footage in **Library** and choose **New video** for each story. Each video gets its own timeline, versions, conversations and exports. **Show tracks** and **Back to Agent** keep the same cut and undo history.
- **Find a moment.** Search available words, audition a passage and adjust the range before inserting it. English speech recognition requires Apple silicon and macOS 26 or later. The first transcription may download an Apple language model. You can always set times by hand. Optional text to speech uses [uv](https://docs.astral.sh/uv/) and separate voice downloads.
- **Draw on video.** Pause on a frame and choose **Draw** above the preview, or use **Overlays → Draw** in the timeline. Draw with the pen, stamp a star or click a stroke with the eraser. Use **Replay ink** to check the animation and **Done** to save. Double-click the drawing or its **Freehand** timeline block to revise it. Drag the block or its edges to adjust timing.
- **Reuse a look.** Use **Saved looks → New look** to save typography, colors and other visual treatments. A look you set as a default can be cleared in **New video**. A drawing can be bound to different caption words. If a word disappears, repair the drawing or remove it before export.
- **Keep footage private.** A mask protects the source across videos in that project. Cue hides automatic posters and prevents sending frames or spoken words from that recording. Select just that recording in Library for **Search words locally**. This opens a text-only search. An uncovered use in another cut needs repair before export. Check older exports separately. A new mask cannot change an existing file.

### Choose a canvas and export format

- In **New video**, choose portrait, landscape, square, 4:5, 4:3, ultrawide or a 4K preset. **Custom size** takes even widths and heights from 2 to 8,192 pixels. Choose a starting size under **Settings → New videos**. Very large frames require more memory.
- To resize an existing video, open **Frame** above the preview. Enter dimensions, swap width and height or choose **Match current clip**. Select **Apply size**. Undo restores the previous framing. Check the crop and overlays before exporting.
- Select a shot and open **Transform**. **Fill** crops to cover the canvas. **Fit** shows the whole recording with black bars where needed, before zoom. Cue blocks framing changes that could uncover a masked area.
- In **Export**, choose **MP4** or **MOV** under **File format**. Both use H.264 video and AAC when audio is enabled. Clear **Include audio** for a silent file. Change the default under **Settings → Export**. Existing settings keep MP4 by default. Each finished file has a preview and **Save a Copy** in **Past exports**.

### Mac updates

**Upgrading from 0.1.0?** Install the [current Mac preview](#cue-desktop-for-apple-silicon) manually once. It opens your existing library and can download future previews and stable releases automatically.

After that, Cue checks GitHub 30 seconds after launch and every six hours while open. It downloads eligible updates in the background. Quit normally to install an update, then reopen Cue. Your library stays in place. Checks send no filenames, footage or chat content.

Choose **Cue → Check for Updates…** for a manual check. Uncheck **Cue → Automatically Download Updates** to stop future background checks and downloads. Preview builds also receive prereleases. Local development builds skip updates.

### Direct an edit

Sign in to Claude Code or Codex on your Mac. If Cue doesn’t see the account, choose **Settings → Agent → Check again**. The model picker shows sign-in status and keeps the effort setting for each model. Requests use the account for the selected provider.

Add your recordings and describe what you want. **Quick draft** can make a first cut and explain its choices without an interview. **Direct with me** pitches a cut and asks one question at a time. Both modes support precise instructions like “Trim the last two seconds.” Switch modes beside the message box without starting over.

For a first cut, Cue samples up to 12 frames from each eligible recording on this Mac. It reports recognized scenes, clips with only timing and unavailable footage. These are estimates. Fast events can fall between samples. **Review first** opens the new video and shows what will go to your provider. Scene labels stay on this Mac unless you opt in for that message. Review and reset the selection in **What Cue sees**.

Choose **Create video and send** to go straight to a footage edit. In an ordinary chat, **Enter** or the arrow sends a message immediately. **Review motion brief** starts a [conversation beside the player](#make-motion-graphics). You review any model request before sending it. **Shift+Enter** adds a line. Opening an old draft never sends it.

Try “Can you make me a day-in-my-life video?” or choose **Make a first cut**. You can play the result, change it or **Undo**. If a previous chat only gave advice on a first cut, **Make this cut** reuses your message.

Ask for more changes in the same chat, even with nothing selected. A question such as “Where could I cut faster?” leaves the timeline alone. Say “Preview a shorter opening” to see it before applying. Cue also asks you to review changes such as removing shots, adding drawings or matching a reference.

Open **What Cue sees** next to Send to change what goes with your message or see the exact outgoing text and images. **Clip list** includes selected recordings by number and duration, style settings and any shot times picked on your Mac. **Timeline** also includes current edits and your selection. Protected recordings and the chosen reference stay out of the clip list. If the provider returns only tips for a simple first cut, Cue can assemble a rough cut locally.

**Recent chat** lets a follow-up use up to three ordinary text exchanges from this conversation with the same model and footage. Uncheck it to send without that context. Messages with scene labels, attachments, notes, a selected range or a reference are excluded from automatic follow-ups. Start a **New chat** for a fresh conversation.

**Still frames** and **Transcript** start off for each message. Choosing one also enables the corresponding switch under **Settings → Agent → Footage sharing**. The command-line tool may supply additional instructions. Stopping a request cannot recall information already sent.

#### Review an opening

Open a saved cut with footage and choose **Review opening** in an empty chat, or **Skills → Review opening…** above the message box. Drag the end of the opening to review up to ten seconds. The starting length is three seconds or the length of the cut, whichever is shorter.

- **On this Mac** checks shot timing without an AI account. **Add note to chat** keeps the timestamp and an idea to try. Use **Jump to** to see the moment. Your unfinished message stays in the box.
- **Ask** uses the model and effort selected in chat. Enter a question and choose **What Cue sees**. The request includes shot timing. You can add up to four source stills and saved words within the opening. Stills can show more than the final crop. Both choices start off each time and enable the corresponding sharing permission in Settings. In projects with protected footage, Cue withholds the words.
- Check the prompt and images before choosing **Send**. This uses one request on your account. When Codex reports usage, the note shows the combined input and output token count. Cue keeps review notes out of subsequent AI requests.

The **Editor** can preview a closer start or a silent glimpse of shot two on eligible cuts. These are local edits with fixed bounds. Use **Current** and **Proposed** to compare, then **Discard** or **Keep opening**. The original sound, captions and later shots stay in place. Press **⌘Z** to undo. A locked first shot, a conflicting layer or too little footage can make a preview unavailable.

#### Refine the playable cut

1. Try “Make a quiet travel diary. Keep my narration in order.” In **Direct with me**, play the proposed cut. When two openings are available, switch between **Opening A** and **Opening B**. A silent glimpse of a later shot or a closer crop can change the opening while keeping the sound.
2. Select a storyboard thumbnail to jump to that shot. During a preview, **Shot 2 only** limits your next revision to shot 2. Clear the chip to work across the preview. Lock a shot to keep Cue from changing its content, timing and overlapping layers.
3. Click the picture in Agent view, or use **Comment here** to pause and pick a spot. For a keyboard shortcut, press **C** then **Enter** to pin the center. The note follows the frame and spot you chose. **Enter** saves a local comment, **Shift+Enter** inserts a line, **⌘+Enter** asks Cue for an edit and **Escape** cancels. Asking sends the words, time and position. The pin grants no image access. Use **Show comments** above the picture for saved notes. With manual tracks open, use **C** and pick a point.
4. Try “Let this shot breathe.” Watch the progress by the player. Compare a revision with its previous version or your saved cut. **Keep** saves one undoable edit. **Discard** leaves the saved cut alone. **Show tracks** and export use the saved version.
5. **You decide** delegates one choice. **Handle the rest** returns to Quick draft with your locks. Open **Decisions and locks** to review assumptions, reopen a question or unlock a shot. Decisions stay with the video. **Add to message** lets you bring a choice into another chat.

#### Add an editing skill

A skill can guide an edit, draw editable shots or check timing. Either editing mode works without a skill.

**Skills → Browse starter skills** opens four free examples bundled with Cue. Search for **Day in the life** or **One-take tutorial** to walk through an example edit. For **Chapter labels**, select a chapter and choose **Run local sample** to try its engine on Cue’s artwork. Type a new label to change the result. The exercise uses no project files or AI account. Closing it discards your changes.

For **Pacing check**, choose **Review installation → Run on sample**. Look for a quick flash on shot 2 and a long hold on shot 4. Choose **Include analyzer** to run it on your own cut. In the editor, finish reviewing any pending changes, then open **Skills → Check pacing** above the chat box. Pick a range, inspect the frame counts and choose **Run check**. Select a result to jump to the shot. Nothing is edited or sent to a model. Selecting the written guide in chat only uses its instructions.

Pacing check flags shots shorter than a third of a second, holds of at least four seconds and the third shot in a run of equal lengths. It checks lengths alone. Play the shot before deciding whether to change it.

Each starter includes its release history. **Report a problem** shows the public skill details you can copy into a blank GitHub issue. Nothing is sent automatically. Keep project details, footage and account information out of public reports.

The catalog ships with Cue. Maintainers can mark a release as withdrawn with a reason in `shared/skillCatalog.ts`. Changes take effect when you install that Cue update. Unlisted, withdrawn or altered copies stay off. Check the bundled version, restore an available earlier version or remove the skill. A replacement stays off until you enable it. Existing edits still play and export.

Choose **Review installation** to see the exact version, instructions and access. You can install Chapter labels as **Guides only** or **Include engine**. The optional engine makes separate text, number and shape layers on a transparent canvas. Enter one short label per shot in the approved copy, for example `Capture | Arrange | Share`. Keep each label to 22 characters or fewer. Use **Check bundled version** to review changes after an app update. Installing an update keeps a disabled skill off.

For any compatible graphics engine, open **Exact sample inputs** in the installation review. Choose **Run on sample** to try the reviewed version in the local graphics worker. Play the two-second shot or drag through individual frames. The sample uses Cue’s own data and needs no project or AI account. To stop a run, choose **Stop sample** or leave the review. Reopen the review to run again. Installation is a separate choice.

See [Timing analyzers](#timing-analyzers) and [Editable graphics engines](#editable-graphics-engines) for the local APIs.

1. Open **Skills**. Paste a public GitHub repository link if it contains one skill folder. If there are several skills, paste the folder link `https://github.com/owner/repo/tree/ref/path`. Use a commit ID for a specific revision. You can also choose a standalone local folder outside global agent skill directories. Cue looks for `SKILL.md`, `cue-engine.json` or both.
2. Review the source, version, licence, files, requested tools, data access and actual instructions. A package that needs external code can sometimes supply separate written guides. Cue lists what it skipped. Where available, choose **Guides only**, **Include engine** or **Include analyzer**. Inspection and installation run no package scripts. A local render or timing check requires a separate review.
3. **Skills · Auto** matches enabled names and descriptions to your message. Choose the creative lead yourself, mention a skill as `$quiet-story`, add a specialist for one request or pin a project lead. Inspect the selected roles, versions and outgoing guidance in **What Cue sees** before sending.
4. A new lead guides future requests. **Preview on shot** and **Preview unlocked shots** show what that lead would do to an existing edit. In **Skills**, disable or remove a skill, review an update or compare the previous version before rolling back. Kept edits remain editable and exportable without the skill.

To keep the instructions and remove the current renderer, open the installed skill and choose **Keep guides only**. A disabled skill stays off. Restoring the engine from its source requires a new review, even if the package version is unchanged.

For example, save the following as `SKILL.md` in a folder named `quiet-story`.

```markdown
---
name: quiet-story
description: Quiet cinematic travel stories with a natural pace.
---
Find a moment that establishes the place. Keep narration in order.
Let gestures finish before cutting. Check that the last shot feels settled.
```

#### Prepare a skill for sharing

Use a clean folder with `SKILL.md`, a compatible `cue-engine.json` or both. Include a licence file or set `license` alongside `name` and `description` in the guide. Put linked text guides directly in `references/` with short names like `beats.md` or `opening-shot.txt`. Leave out project files, personal settings, media, hidden folders, extra tools and scripts. Review each line for sensitive material, including anything inside the engine source.

From a Cue checkout, run the first command to inspect the complete local package. For an update, add `--against ./previous-export` to both commands to check the same publisher and skill, require a newer version and see the changes. Supply the printed review ID only if you have the rights to distribute every file.

```sh
node scripts/review-skill.ts ./draft --publisher "Your studio" --version 1.0.0
node scripts/review-skill.ts ./draft --publisher "Your studio" --version 1.0.0 \
  --confirm-rights REVIEW_ID --export ./new-export
```

The second command creates a new folder. It never submits, publishes or installs a skill. Changing the reviewed text, publisher or version requires a new review ID. Cue checks the exported `cue-package.json` against the exact file list, normalized UTF-8 text and engine requirements when importing. Compare the digest with one you trust. The publisher name is self-declared and the package carries no identity verification.

### Borrow from a reference

In **New video**, add the main take first. Add any screen recordings and B-roll as extra footage. Choose **+ Reference** for the example. It stays off the timeline. On an existing video, open **Studio → Match**. Cue can build a preview on this Mac without signing in to a provider.

- **Keep my cuts** starts on. It locks the order, timing, speed and camera audio of your shots. A new edit starts from the first recording in full. **Trim in order** uses all selected recordings in order. On an existing edit, turning off **Keep my cuts** lets Cue shorten shot ends where the attached captions, sounds and visuals allow it.
- For a local first cut, choose **Match shot rhythm** to cut your recordings to the example’s timing. Keep recording order for a chronological story or turn it off to alternate between takes. Cue balances screen time across the selected takes and skips ahead without looping footage. For short recordings without caption timing, it looks locally for clearer moments with less camera shake. If you run short, the preview fits the rhythm to the available time and reports extra cuts. Camera audio follows each shot, so listen for clipped words.
- **Add ticks on cuts** adds editable Cue sounds to the first 128 reference cuts. The reference audio stays out of your video. Saving the look remembers these choices for new videos. Applying the look to an existing edit keeps your cuts locked.
- Pick color, camera moves, transitions, captions, titles or punch-ins. **Silent inserts** uses additional selected footage. Screen recordings with “screen” or “display” in the name appear as an inset. Other clips fill the frame. Review these choices in **Script**.
- On a long talking take, **Punch-ins** repeat the timing of a shorter example and follow nearby caption starts. The take and its audio play once. Scrub the aligned tracks to compare the result with the muted example. **Apply match** makes one undoable edit. **Save look** stores your selected settings, per-shot timing, looks and text measurements locally so a future video can use them without the file.
- **Studio → Script** opens existing timed captions. On supported Macs, transcribe locally to add captions to a take. Select a line to jump to it, mark it in the editor or place a visual over it. Review changes before applying.
- **Studio → Cover** suggests four frames across the edit, favoring clear faces where Vision can detect them. You can select another frame, change the headline and layout, and check the crop in a sample profile grid. Cue hides the timeline’s titles and captions for the cover. Save separate 1080 × 1920 portrait and 1080 × 1350 feed PNGs. Cover edits leave the video unchanged.

#### How visuals travel with a shot

In `edit.json`, a clip can have a `visuals` array. Each entry has a `kind` of `punch`, `screen` or `broll`. Its `from` and `frames` are whole output frames relative to the clip. Keep these intervals sorted and non-overlapping. The end frame is exclusive. Screen and B-roll inserts also have `src` for a selected recording and `in` in source seconds. They play silently at normal speed. All visuals move with the host clip. Splits and trims adjust their windows and insert offsets. Only generated visuals have `auto: true`, so matching again can replace those while preserving manual edits. A recording protected by privacy masks cannot be used as an insert.

#### Ask the agent for a match

1. In an empty Agent chat, choose **Add reference**, or write what to match. When available, **Review with Cue** carries a local match into chat. For example, “Copy the pacing and caption placement. Keep my footage, words and colors.”
2. Open **What Cue sees** if it isn’t already expanded and leave **Clip list** or **Timeline** checked. Under **Reference, notes and history**, choose a video from this project or click **Add reference…**. The file stays in the project’s Library. Cue excludes it from the footage, audio and transcripts the agent can use in this request.
3. Check the estimated shots and median shot length. Cue measures colors, camera moves, transitions and recurring captions on your Mac. Leave **Reference stills** off for measurements alone. Turn it on for a **Quick sample** of up to six images or choose **Motion detail** for up to 128 stills across the video. Click any image in **What Cue sees** to inspect it. Use the arrow keys to step through the images and Esc to return. They can show faces and words. Your own footage stills have a separate switch. When both are on, more reference sheets can leave room for fewer footage stills. Cue shows the counts before sending.
4. Review the proposed changes before applying them. Turn off **Keep my cuts** to ask for trims. With it on, Cue checks the complete proposed timeline for changes to your locked shots, including changes spread across several steps.

Finished videos give approximate results. Similar scenes, fast edits, complex motion and unusual text layouts can be missed. Cue can estimate caption placement, size and ink, but cannot recover the original font or filter settings from a finished file. Stills can help the agent suggest a closer font.

You can also pick a saved Cue edit for its shot effects, transitions, timing and text styling. To reuse styling inside the current cut, select a caption and ask “Copy this caption’s typography to the others. Keep their positions and animation.” No reference file is needed.

### Make motion graphics

In **New video**, try “Turn the bars in my logo into a waveform, then a skyline.” Or choose **+ Reference** and try “Recreate the Dusk demo for Cue” with the demo video. With no footage to cut, an animation request or a reference starts in **Direct with me** unless you chose a different mode.

1. **Play the reference.** Cue measures it on your Mac, shows the actual shots and pitches a direction in chat. Pause and ask “Why does this shot work?” or answer the question Cue asks about the colors, pace or ending. You can type a reply or pick an option.
2. **Try the direction.** Add your logo and product images. Check the name, accent and approved copy in **Brand kit**. **Preview locally** sketches a launch, waveform or route without calling a model or using a skill. For a model draft, check the suggested [editing skill](#add-an-editing-skill) or choose one, then use **Review draft** to see the outgoing text and images. Cue validates the drawings in an isolated process. It flags uncertain matches and fills gaps with editable local artwork.
3. **Refine the preview.** Play it, pause on a shot or click a layer. Ask “How could this stand out?” Questions leave the cut untouched. **Ask a follow-up** quotes the last answer for discussion. **Use this direction** or “Do that” prepares a change for review. Choose **Try locally** for simple changes like “Make shot seven blue.” This changes the backdrop and keeps the logo. Open **Controls** for duration, format, layers and keyframes.
4. **Keep the cut.** Opening and sound choices update the playable preview. **Lock shot** protects a shot and **Undo change** reverses the last revision. **Keep draft** saves the result as one undoable edit. When Cue flags differences, review them before choosing **Keep with differences**. **Discard** leaves the saved timeline alone.

Keep a draft before leaving the video or quitting. The conversation stays in chat, but unapplied previews live in memory. New revisions can use a preview for up to 30 minutes. Cue holds up to 32 previews or 32 MiB, whichever fills first. If one expires, keep the current result while its sources are still valid and reopen it for more changes.

#### Choose who draws each shot

When the lead skill has an engine, **Review engine** shows what it would receive on this Mac. Open **Exact inputs** to see each shot’s size, duration, seed and permitted brand values or picture handles. Choose **Render preview** or **Cancel**. With a combined package, **Review draft** lets you send the guides to the model first. Play the resulting Cue draft during engine review. **Use Cue draft** skips the engine run.

- **Auto** starts with the project. Cue keeps custom drawings, the closing card and shots that need selected reference colors, framing or movement. The engine can draw the other shots.
- **Prefer skill’s engine** gives the engine more shots, including the closing card. Cue can still preserve overlays, selected pictures and approved copy, and fill shots the engine declines. Check the shot strip for the renderer that actually drew each shot.
- **Override one shot** in the renderer menu or say “Use the skill’s version for the opening.” Cue remembers the choice when you keep the draft. “Use Cue instead” switches the selected shot to Cue. “Switch back to Auto” keeps the current artwork and restores the original choice for the next redraw.

For a color change, try “Keep the motion, change the background to blue” and choose **Try locally**. Layers, playback and export still work when a skill is gone. **Regenerate shot** needs a fresh review when it uses an engine. If a pinned version is missing or turned off, keep the shot, restore the skill through **Skills**, or preview once with Cue. That one-time preview preserves the pin.

#### Choose what to borrow

- In a launch film, Cue holds the mark at the center and reserves the ending for the brand and approved copy. The model can design the intervening shots. The reference stays off the timeline.
- When the timeline contains only graphics, MP4 and MOV exports use lossless intermediate frames and BT.709 color to keep solid colors close to the chosen palette. The final video still uses H.264 compression.
- To match an example, add a **Reference video**. Check the shot boundaries, split or merge shots, and select the features to carry over. Asking for “the same colors as the reference” preselects **Colors**. This includes each shot’s measured palette and carries the closing color into a launch title. You can change the checkbox before sending. Choosing colors never selects stills. Fast camera moves and overlays can fool the detector.
- To show the model what happens, enable **Allow frame sharing** in **Settings → Agent**. Choose **Every shot** for one still per shot or **Motion detail** for up to 128 frames, with extra views inside longer shots. For more than 128 shots, **Sample shots** spreads the selection across the video. Scrub to add or remove individual frames, or choose **Clear** for measurements alone. Review shows the exact images, grouped into sheets for large selections. Successful requests clear the selection. **Stop** keeps it for a retry. The original video and audio stay local.
- For an existing cut, open **Studio → Motion → Overlay**. Set the start frame or enter words from the local transcript. The overlay follows its clip. **Append** puts new scenes after the current edit.
- Select a shot or layer to adjust timing, keyframes and artwork. Lock anything you want to preserve. In **Revise**, try “Change only the background of shot seven to blue.” Check the reported differences, then apply the proposal as one undoable change. You can reopen, play and export saved graphics without contacting a model.

The [product requirements](#reference-matching-and-motion-graphics-prd) describe the launch film test and the criteria for evaluating these workflows. The [recreation handoff](#recreate-a-launch-film-with-a-new-brand) explains what it would take to preserve every shot and animation when changing brands.

### Make a video with a team

Open **Teams → Create a team**. Give your director and editor a goal, pick each bot’s model and effort, then choose **Create team**. You can have one to six bots. Try **Review storyboard** with “Make a seven-second Reel about river otters. Show the tracks first and reveal the animal at the end.”

- **Chat only** gets ideas. Use `@Editor` for one reply or `@Director @Editor` for a handoff in that order. With no mention, everyone takes one turn. Select the call count to see who will receive your brief.
- **Review storyboard** shows two to eight portrait title cards and their timings. Choose **Create project** to save them. **Create video project** gives Cue permission to save a new project directly after the replies.
- **Open video** takes you to the timeline. Click a shot on the **Motion** track, choose a text layer, change its text, then **Check changes → Apply changes**. The back arrow returns to your team.
- Choose **Ask for a bot** to draft a request to your first teammate. Describe the job and send it. If a bot proposes a specialist, **Review bot** lets you edit its name, instructions, model and effort. Choose **Approve and add** or **Decline**. Adding a member sends nothing.

**What leaves your Mac.** Cue keeps team settings, conversations and schedules in the app profile. Each selected account gets your brief, shared team notes, that bot’s instructions, participant names and earlier replies from the same round. **Quote** includes a previous reply in your next brief. Teams cannot read footage, change existing projects or publish videos.

**Account use.** Each bot can make one request per round. If a round uses both providers, Cue checks both sign-ins before sending. A login check cannot confirm remaining credits. Set a token threshold in **Edit team** to stop before the next call when reported usage reaches the threshold or is unavailable. A single request can exceed it. **Stop** prevents later turns. Requests already sent may still count toward usage.

**Schedules are optional.** Choose **Schedule**, select a local time every day or once a week, and review the brief, recipients and output. **Enable schedule** allows those runs without another prompt. Cue runs on this Mac. After sleep or quitting, Cue runs at most one missed round per team when available again. An interrupted round stays visible and won’t retry automatically.

**Pause all** stops the current conversation and skips missed rounds when you resume. Use **Edit schedule → Turn off** to cancel one schedule. Editing the team or adding a member turns its schedule off. **Edit team → Clear chat** removes the conversation and turns off its schedule. Save any storyboards you want first. Videos already in the Library stay there.

### Compare published videos

In the desktop app, open **Insights → Explore sample** to try a report without an account. Choose **Import report** for your own videos. Review the titles, available measurements and skipped rows before saving.

Select a post and open **Analytics coach**. Pick a metric to compare with the median of at least three other posts in that platform’s current report. Search only filters the list. Likes, comments, shares and saves are shown per 1,000 views. Cue skips missing measurements and rates with no positive view count. The comparison and experiment idea run locally. Compare posts of similar ages before drawing conclusions. These reports don’t show where viewers stopped watching.

Use a UTF-8 CSV or tab-separated export with English headers, up to 2 MB and 1,500 videos. You can also choose **Paste table** and paste spreadsheet cells with their headings. Each video needs an ID or link and at least one measurement. Keep IDs as text so spreadsheet rounding cannot change them. Cue reads IDs locally from links and discards tracking parameters without visiting the posts.

| Platform | What to export |
| --- | --- |
| Instagram Reels | In Meta Business Suite, select Reels and include Post ID or Permalink, Description and metrics such as Views, Reach and Saves. If the export contains both Plays and Views, keep one. |
| TikTok | In TikTok Studio, use one row per video with Video ID or Video link, Video title and metrics such as Video views, Likes and Shares. |
| YouTube | In [Studio’s Advanced mode](https://support.google.com/youtube/answer/9717005), filter to Shorts if desired. Export by video and pick `Table data.csv` with Content, Video title and Views. |

Creators with developer access can choose **Use an access token** for a one-time read. [Instagram professional accounts](https://developers.facebook.com/documentation/instagram-platform/reference/instagram-media/insights) require an Instagram Login token with `instagram_business_basic` and `instagram_business_manage_insights`. [TikTok](https://developers.tiktok.com/docs/en/tiktok-api-v2-video-list) requires `video.list`. Cue requests up to 20 recent public videos, looking through at most 60 recent Instagram posts for Reels. Cue sends the token to the selected platform through the local desktop service, discards it after the request and never refreshes in the background. Use the CSV option if you don't have a token. Never paste a password.

**Rank by** changes the comparison across the report. Searching narrows the list and leaves the summary alone. A dash means the measurement was missing. Cue omits totals for incomplete columns, averages, percentages and reach. The platforms count views differently.

Select a video and choose its **Cue edit** to reopen it later. Link the same edit on another platform to see its results alongside the first. Links point to the current edit. They don’t freeze a version. Saving replaces that platform’s report and keeps links for matching post IDs. When switching between Reel permalinks and media IDs, include both in one of the two reports so Cue can match them. Conflicting IDs stay separate.

To compare two imports, select **Compare with my last report** before replacing one. Cue keeps just the previous numbers for matching posts and measurements. A change is the difference between the two reported values. Check that the reporting windows and metric definitions make sense together. The import dates only tell you when you brought the data into Cue.

Reports and links stay in the app profile on this Mac, outside projects, exports and AI requests. **Forget report** removes that platform’s local data without changing published posts or Cue edits. **Remove comparison only** keeps the current report and links.

### Library, recovery and migration

The default Mac library is `~/Movies/Cue Desktop/videos`. **Settings → Storage** shows the location and lets you clear generated previews. The app profile also holds local conversations, drafts, preferences and personal styles.

To bring in an older project, save and close browser Studio, choose **Settings → Storage → Import a copy**, then select the folder containing `edit.json`. Review the import counts and any warnings before opening the copy. The original stays in place. Browser chats, drafts and preferences stay in the browser.

If a recording goes missing, relink the original in **Library**. Cue checks its contents. A recording already missing at import has no verified copy to compare against. Import a replacement and swap that shot manually. Removing unused footage moves the managed copy to the project's recovery folder. It still takes up disk space and can be restored from **Removed recordings**.

Cue keeps the previous cut in history before replacing it. If there’s too little space to keep that copy, the saved file stays in place and your changes remain open for **Retry**. Recovery skips versions that would lose comments or sounds when loaded.

If the app offers a recovered draft or a saved version, check the video and review the mask warning before restoring. A damaged cut can lock its project because videos share protections. Other projects remain available.

### Back up before changing versions

1. Finish imports and exports, check the saved status, then quit Cue. Keep a copy of the current app.
2. In Finder, use **Go → Go to Folder** to copy both `~/Movies/Cue Desktop` and `~/Library/Application Support/Cue` into a dated backup. Keep them together. The second folder holds the app profile.
3. To roll back, quit Cue and move both newer folders aside together so later work survives. Copy both matching backup folders back to their original locations, then open the previous app. Check the projects and their footage before resuming edits.

Some older builds cannot read projects that track removed recordings or unverified missing originals. They can list the project as unavailable. Always roll back with the matching backup. Avoid mixing files across versions or editing Cue’s internal records.

</details>

<details>
<summary><strong>Mac development</strong> · Local setup, tests, releases, and performance</summary>

### Build and check the Mac app

Use an Apple silicon Mac with macOS 26, the matching SDK, Swift, Node.js 26, npm and FFmpeg (`brew install ffmpeg`). Install Chrome for the browser tests. The first build downloads Electron and the pinned Chromium renderer.

```sh
npm ci
npm run dev
```

**To work without opening windows**, run `npm run verify:background` after `npm ci`. It type-checks and builds Cue, tests opening reviews and Teams with scripted replies, exercises the editor in a muted, temporary browser profile, then checks offline image and video exports. It uses generated footage, simulated chat and a temporary home folder. It stops if the bundled headless browser is unavailable. To repeat the checks on the same build, run `node scripts/verify-background.mjs`.

The creator workspace check imports a CSV, reloads Insights, tries a starter Skill, installs its reviewed engine and switches to guidance alone. It uses the built UI and utility process with a temporary library. Run `node scripts/check-creator-workspace.mjs` against the packaged app or add `--staged` after a desktop build.

The headless shell reloads pages on Back. Mac CI also runs `npm run verify:editor -- --workspaces` in full Chrome to cover cached pages. Native windows, menus and permission prompts still need the desktop checks.

Run `node scripts/check-hook-review.mjs` after building to exercise local feedback, previewed sharing, cancellation and the editor comparison with numbered footage and a test CLI. Add `--packaged` to check the app bundle and `--export` to verify the picture and original sound on every exported frame. The creator workspace check covers the coach with a small CSV and the built-in sample.

Run `node scripts/check-teams.mjs --packaged --export` after packaging to verify bot invitations, model choices, schedule catch-up, group privacy and a seven-second export in a temporary profile. It uses scripted replies. Omit `--packaged` to test the staged build.

**For everyday Mac development**, `npm run dev` rebuilds and launches Cue. Import a practice clip, edit, export, then quit with ⌘Q. Run it again after code changes. Use `npm run dev:open` to reopen the last build in seconds. Both commands keep projects and preferences in this checkout’s ignored `.cue-dev/` folder across launches. They skip updates and don’t use your normal agent sign-ins. Keep originals elsewhere. Removing the checkout also removes its practice library.

**For quick UI changes**, run `npm run demo` and open the printed URL. Vite updates the browser as you edit components and styles. Each run creates practice footage and simulated chat. Use the Mac build for desktop-only flows.

| Check | Command |
| --- | --- |
| Run one suite during an edit | `node --test scripts/desktopUpdates.test.ts` |
| Check types and run the default tests | `npm run typecheck && npm test` |
| Build the ad hoc app without opening it | `npm run package:desktop` |
| Exercise the last build with generated footage | `npm run verify:desktop` |
| Reproduce Mac CI locally, including window-based checks | `npm run ci:mac && npm run verify:direction` |

Launching the app directly from Finder or using `npm run desktop` uses your regular Cue Desktop library and agent sign-ins. Use `npm run dev` to keep practice edits separate.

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
# Use the packaged app, an isolated library and simulated providers.
npm run verify:direction
# Repeat the Skills, directing, reference and motion checks without opening windows.
# Uses the staged UI and server, scripted replies and the bundled headless browser.
# Native menus, window behavior and Electron's protocol still need the desktop run.
node scripts/verify-background.mjs --direction
# Optional checks on Macs with the Golden Gate aerial and Big Sur Road and Coastline thumbnails.
node scripts/check-directing.mjs --packaged --aerial
node scripts/check-directing.mjs --packaged --aerial --share-labels
# Optional network check. Review the pinned public launch guides and cancel.
node scripts/check-desktop-skills.mjs --packaged --github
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
# Cancel a real export, retry 1,200 cuts and verify every frame and tone in the ten-minute movie.
# Use the staged tools from npm run build:desktop. The duration is in seconds.
# Omit --hd for a faster 160×90 trial. With --hd the recordings and export are 1920×1080.
node scripts/check-export-retry.mjs 600 --hd
node scripts/check-offline-render.mjs
```

The last check restricts the packaged server and its helpers to loopback traffic and checks a still and an MP4 after restarting. It does not launch the Mac window. For an end-to-end offline run, use `npm run verify:desktop -- --offline` on a disconnected Mac. It checks network interfaces before and after the run.

### Test and release Mac builds

[Mac build](https://github.com/aaf1007/cue/actions/workflows/mac.yml) runs on pull requests and pushes to main. It checks the source tree and types, packages Cue on Apple silicon, runs tests including the Electron lifecycle and updater, and checks import, timeline edits, restart, motion and MP4 export. It has read-only repository access and no Apple credentials. A merge never publishes an update.

The packaged direction step reuses that build for Skills, directing, reference chat and motion checks. It uses temporary libraries, generated media and simulated providers. To avoid opening windows on your own desktop, let the Mac runner run this step.

For a full packaging rehearsal, run **Mac build → Run workflow** and select the installer option. To keep an image on your own Mac, install Python 3 and pkg-config and run `npm run release:rehearse`. Start with a fresh `dist/release` directory path (move any previous run aside). The script downloads checksum-pinned media sources, compiles FFmpeg, tests the prepared app and checks the mounted `-local.dmg`. Local images have no Developer ID or updater. Keep them off GitHub.

#### Publish a signed preview or stable release

1. Choose a new three-part version higher than every previous preview and stable tag. Run `npm version 0.2.1 --no-git-tag-version` for example, then commit both package files and merge to main. Use a new version for stable after a preview, for example 0.2.2. The updater only installs higher numbers.
2. Open [Release Cue](https://github.com/aaf1007/cue/actions/workflows/publish.yml), choose **Run workflow** on **main**, select **preview** or **stable** and enter that exact version without a leading v. Preview is a public GitHub prerelease visible to preview installations. Stable becomes Latest and reaches both channels. Both installed apps use the regular Cue library. Cue 0.1.0 still needs one manual install.
3. After tests pass, review the commit and channel under **Review deployments**. Approving **mac-signing** authorizes signing **and publication**. The workflow rebuilds, signs with Developer ID, notarizes and staples the app and image, checks Gatekeeper and the update ZIP, then tests the signed app. Only the final job can publish. It checks the draft’s DMG, updater ZIP, media sources and checksums against the signing job before publishing the matching tag. A failed upload can leave an unpublished draft. Inspect it before retrying. Existing tags and drafts are never overwritten.
4. Check the installer on a fresh Mac and upgrade from an earlier update-enabled copy. Confirm the version after reopening, then test an offline export. Update the download links above when changing the recommended build.

#### Signing configuration

Restrict the GitHub environment `mac-signing` to the `main` branch, require owner review and disable admin bypass. Store the Developer ID Application identity including its private key as base64 `MAC_CERTIFICATE_P12` and its password as `MAC_CERTIFICATE_PASSWORD`. Store the base64 App Store Connect team key as `ASC_KEY_P8` with `ASC_KEY_ID` and `ASC_ISSUER_ID`. Keep these as environment secrets. The job imports the identity into a temporary keychain and removes the keychain and API key before testing.

The disk image uses standalone FFmpeg 9.0.2 tools built from source for imports and previews. Remotion uses a separate patched FFmpeg n7.1 for export. Both builds are GPL v2 or later. The local app uses the pinned @seankit tools until the release step replaces them in a separate copy. When changing the compositor version, update the matching source archive and digest in `scripts/release-media.sh`.

The app includes notices under `Contents/Resources/app/licenses` and `Contents/Resources/app/browser`. Before redistributing, review [Remotion eligibility](https://www.remotion.dev/docs/license/faq), [terms for video creation tools](https://www.remotion.dev/docs/license/pricing), [FFmpeg distribution guidance](https://ffmpeg.org/legal.html), codec rights and the [Electron security checklist](https://www.electronjs.org/docs/latest/tutorial/security). Keep the corresponding media sources and checksums available with the download.

### Measuring preview performance

After packaging, run `node scripts/benchmark-desktop.mjs` to time ten pairs of fresh and reused profiles. Run `node scripts/check-desktop-playback.mjs --packaged --compare-browser` to compare the Mac app with browser Studio on a generated 42-minute 1080p recording. Append `--4k` for a 90-second 4K source or `--smoke` for a quick check.

Both players use the same production client build, cut and proxy. The Mac runs first. The browser test launches headless Chrome and an isolated Studio server, which both count toward its memory total. OS caches stay warm. Capturing frames adds overhead and can miss pictures. A second pass with capture off measures the player clock and decoder counters. Audio timing is sampled inside the player with muted output.

Keep the Cue window visible through both passes. macOS can stop painting a covered or minimized window while the media clock advances. Each phase reports any `hidden` intervals in milliseconds from its start. The scores include those intervals. Repeat an interrupted run to measure visible playback.

</details>

<details>
<summary><strong>Cue website</strong> · Build and check the launch page</summary>

The promotional site is an independent Astro project in `website/`. Use Node.js 24 or 26. From the repository root, run `npm ci --prefix website` once, then `npm run dev:website` for local development. The editor has its own install and development commands.

For a static host, set the project root to `website`, install with `npm ci`, build with `npm run build` and publish `dist`. By default the site lives at `/`. For a subdirectory such as `/cue/`, set `SITE_BASE=/cue/` at build time.

The first build needs access to the public GitHub release assets. It verifies their SHA-256 digests, caches the originals in `website/.cache/` and uses FFmpeg from npm to prepare the site's media. No runtime server or credentials are required.

Astro renders the landing page at build time. Tailwind CSS handles the layout, TypeScript and Motion handle the desktop and viewer, and React hydrates the editing demo as it approaches the viewport. Update the Mac download version in `website/src/project.ts` after a release.

Drag a sample photo onto the editor or choose one from **Footage**. Move a focused desktop item with the arrow keys. **Home** or **Tidy up** restores the layout. Share a shot with `?shot=paddle#editor` or the timeline with `?view=timeline#editor`.

Under **You call the shots**, choose **Try a Skill**. Pick a shot and switch **Postcard** on and off to compare the handwritten title with the original. The sample runs in the browser without an account. Link directly to it with `?feature=skills#features` or open the drawing demo with `?feature=draw#features`.

From the repository root, `npm run check:website` runs Astro's type checks, builds the site and exercises the result in headless Chrome. Set `STUDIO_CHROME` to your Chrome executable outside macOS. Use `npm run preview:website` to inspect the built site locally.

</details>

<details>
<summary><strong>Browser Studio</strong> · Run locally, edit a practice project, and export</summary>

## Browser Studio

The instructions below cover the browser version. Start on **Home** with your clips and a sentence about the video, or open a project. In the editor your footage is on the left, the video in the middle, the assistant on the right and the timeline below. Selecting a clip, a text or a sound shows its properties in the assistant's place, and **Settings** has a light and a dark theme.

### Run browser Studio locally

The tested setup is macOS, Node.js 26, npm, Google Chrome, FFmpeg and ffprobe. Chrome is used for video export and the browser checks. Set `STUDIO_CHROME` if Chrome is installed at a different path.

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
7. To add a sound effect, open **Sounds** on the left. Press a tile to hear it, and its **+** to put it at the playhead. **Import sound** adds an MP3, PCM WAV or AAC M4A of your own, up to 10 minutes long. Each sound gets a block under the shots. Drag it to move it and pull its edges to trim it. It moves with the shot it starts on. Select it to set its volume, fades, start and length. Sound effects play in the preview and export with the video. Studio makes its built-in ones itself, so there is no licence to check.
8. To add music, open **Sounds**, then **Music**, and choose **Import music**. Studio copies one MP3, PCM WAV or AAC M4A into the project's `music` folder. Set where the music starts, its volume and its fades. It plays from the start of the cut with the camera audio and stops at its own end or the end of the cut, without looping. By default you hear it only in the preview, to time the cut to a song you add later in Instagram. Turn on **Include music in exports** to mix it into the export. Choosing another file turns this off again. **Mute music** silences it in both the preview and the export. **Remove** takes it out of the cut and deletes neither your file nor the copy.
9. **Export** saves a timestamped MP4. For MOV, open the arrow beside **Export** and choose **Export QuickTime**. Both save to the project's `out` folder. You can keep editing, switch projects or reload the page while Studio runs. The export uses the cut you started with. Return to see progress and open or download the result. **Past exports**, in the menu beside **Export**, lists the finished ones, and Home and the project menu link to the last of them. Both formats carry camera audio and sound effects. The soundtrack is included only when **Include music in exports** is on. If included music or a sound is missing, the export stops and says so. Missing preview-only music doesn't stop it. Mixes made in other apps are separate.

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

In browser Studio, **Share**, beside **Export**, has three ways to pass on a finished MP4 or MOV.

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

After `npm run build:desktop`, run `node scripts/check-desktop-formats.mjs --export --screenshots` to check custom sizes, Fit, settings, undo, reopening and playable MP4 and MOV exports through 4K. The check inspects the file container, decoded frames and audio.

For a local motion check, build the desktop app and run `node scripts/check-desktop-motion.mjs --conversation --screenshots --export`. This uses a temporary library, a test provider and generated fixtures. It checks the pitch, reference navigation, sharing approval, follow-up questions, scoped changes, cancellation, undo, reopening and preview frames against an exported MP4. Use `--agent` instead of `--conversation` to exercise the advanced controls.

Set `CUE_DUSK` to the path of a local Dusk demo to try the launch example. The optional `--launch-skill` flag contacts GitHub to review and install the written guidance from [launch-video-skill](https://github.com/SiddDevZ/launch-video-skill) in the temporary profile. It checks that the reviewed instructions reach the simulated provider. Assessing the quality of a model’s artwork requires a separate live run.

Run `node scripts/eval.ts` for the comparison workflow. Use `node scripts/eval.ts demo DIR` with a new directory outside the checkout to practice scoring offline. A full study requires approved inputs, pinned skills, a built desktop app and a signed-in account. Only `run DIR --live` calls the model. Review the sharing and usage implications first. Prepare the randomized scorecards with `review DIR`, import completed forms with `score DIR` and read the results with `report DIR`. Keep the study directory and recordings private.

To compare **how much direction helps within Cue**, start a separate folder outside the checkout with `node scripts/eval.ts direction-init DIR`. Edit `direction.json` with approved assets, a reference, a shared call budget and a script for each brief. Include a second, unseen reference and brand with `heldOut` set. Record the interview answers, storyboard corrections and later reactions before seeing any results. Run `node scripts/eval.ts direction-plan DIR` to shuffle the sessions and record the checkout revision and input hashes.

Work through `sessions/1`, `sessions/2` and so on in order. Start a fresh project and conversation for each card. Quick draft gets the original prompt. Guided adds the recorded answers, Storyboard adds the planned review, and Ongoing continues in Direct with me during playback. Give each run only the listed decisions at the corresponding step. Save the first result and the result of the same final revision. Planning makes no network requests. Actual model use in the editor requires the usual approval and can incur charges.

Put the H.264 exports `initial.mp4` and `revision.mp4` beside each card and fill out `record.json`. Count calls across both phases, active creator seconds, interruptions and corrections. Rate perceived control from 1 to 5. Leave unknown cost as `null`. Set `matchedSetup` to true only after checking the build, model, reasoning effort, assets, time budget and assigned decisions. These are operator reports. Cue cannot infer the settings from exported video. For a failed run, record the reason in `failure` and keep the observed counts. Don’t replace it with a better attempt.

Run `node scripts/eval.ts direction-collect DIR` to verify the schedule and input hashes, copy the completed pairs and measure them. Use `DIR/comparison` with the existing `review`, `score` and `report` commands. Cue checks the collected movies against their saved hashes before creating scorecards or repeating measurements. If a file changed, restore the original from the private session folder. The private summary includes failures, mean participation measures and total cost only where every cost is known.

Reviewers see the common prompt, requested revision and anonymized export pairs. Give them approved reference and brand material separately. When more than one brief has results, use the private `materialSets` key in `comparison/review/panel.json` to label each set with the number shown on the scorecards. Keep that key, the brief IDs and held-out labels private.

The scorecards separate reference matching from originality, brand specificity and preference. Brand and preference are reported outside the weighted quality score. For each reviewer and repeat where all four conditions finished, the highest preference gets a vote. Tied edits split the vote. Scores remain hidden until all reviewers finish.

`npm run check:texts -- --synthetic` needs no recordings, library or sign-in and works from a fresh checkout. It runs the text migration checks in memory and on a generated sample project and history in a temporary folder, then deletes that folder. It rejects `--videos` and `--history`, which name a real library.

`npm run verify:editor` starts a temporary server with its own library, generated video and simulated chat. It exercises the Home page, first import, direct edits, previews, undo, audio controls, transitions, text animations, sound effects, effects, backgrounds, overlays, pictures, comments, sharing and layouts in Chrome, then checks MP4 and MOV exports and measures sound. On macOS 26 it also tests captions, voiceovers and dictation with a made-up voice. It needs no recordings or model sign-in. Add `-- --keep` to keep the test library and screenshots. A failed run keeps them for diagnosis.

Run `npm run verify:editor -- --compare-frames` to compare the preview with rendered frames in Chrome. The check generates 15 projects in the temporary library and covers all six text styles, custom fonts and captions held across cuts. Cue loads the same bundled fonts in preview and export, including when offline.

The source check reads the Git index and rejects unexpected files, binary data and embedded media. The repository holds the editor and website source. Leave recordings, project files, credentials, caches and rendered output outside Git.

`npm run check:history` checks every tree reachable from HEAD, including files removed by a later commit. To run this check automatically on every branch or tag you push, install the local hook in a fresh clone with no other pre-push hook.

```sh
install -m 755 scripts/protect-push.sh "$(git rev-parse --git-path hooks)/pre-push"
```

</details>

<details>
<summary><strong>Design notes</strong> · Reference matching, motion graphics, and evaluation</summary>

## Reference matching and motion graphics PRD

**Proposed for Cue Desktop · December 27, 2026**

A creator should be able to describe an original animation in plain language, preview it in their own video and change one detail without rebuilding the rest of the edit. The first milestone is reliable cut detection. The end-to-end test is a seven-second product launch made from a reference and a brand kit.

<details>
<summary>Read the product requirements, milestones and evaluation plan</summary>

### What creators should be able to do

At the start of this project, the agent’s [custom drawing operation](server/assistantPlan.ts) needed a caption, and [video export](server/render.ts) needed a clip. A creator who wanted an animated logo from scratch had no way to start. The proposal covers three entry points into the same editable timeline.

| Starting point | Example request | Expected result |
| --- | --- | --- |
| A brief and brand assets | “Turn the bars in my logo into a waveform, then a skyline.” | A complete, editable animation that plays and exports without camera footage or a matching preset. |
| An existing cut | “Draw a route across the map when I say Vancouver.” | An overlay attached to that moment. Moving the shot moves the route. With **Keep my cuts** on, shot order, timing, speed and camera audio stay intact. |
| A finished reference | “Use this rhythm and motion with my product and colors.” | A new sequence using the creator’s assets. The creator can choose which timing, typography, movement and layout decisions to carry over. |

Show the proposed shots beside the reference where available. Let the creator scrub, correct a boundary, lock a layer and request a revision by selecting it or naming it. Show what changed before applying the revision. Accepting a proposal makes one undoable edit. Cancelling leaves the saved cut intact.

### Acceptance test with the Dusk launch film

Give Cue the [Dusk reference](https://x.com/buildwithsid/status/2136469519929364884) from the [skill announcement](https://x.com/buildwithsid/status/2136831902099353830), the Cue mark, product screenshots, approved copy and brand colors. Start with an empty timeline and give one instruction.

> Make a seven-second launch video for Cue in the style of this reference, using my brand kit.

The following are proposed acceptance criteria. Keep them out of the generation prompt.

1. **Pacing.** Export 210 frames at 30 fps. Match all eight opening cuts within one frame, with no extra cuts in the first second. Slow the cuts toward the end. Hold the complete, legible Cue name for at least half a second.
2. **Art direction.** Keep the mark centered through the montage. Build at least three distinct scenes in which the mark plays a role in the product story, such as a playhead between two clips. Create fresh artwork and use approved copy from the kit. Exclude the reference’s pixels, audio, branding and text from the export.
3. **Sound.** Place an original tick within one output frame of each opening cut. Let the ending settle. Keep the sounds individually editable.
4. **Control.** Ask “Change only shot seven’s background to blue.” Check that the other shots, the logo, the timing and the audio are unchanged. Undo, redo, save and reopen. Compare preview and exported frames at every cut and on the final title for matching content, layout and timing.

### Why start with detection

At the [baseline revision](https://github.com/aaf1007/cue/tree/927879f3f0cc11efe70d504fd68a93a949f8cbae), the [analyzer](server/finishedReference.ts) samples at up to 30 fps. Its 150 ms spacing rule rounds to five frames at 30 fps, about 167 ms. Several opening shots last only three frames. The first second has nine shot starts on the 30 fps grid, counting frame zero.

```text
Reference     0   4   7  10  13  16  19  23  27
Baseline      0              13      19      27
```

The baseline selected one reference still from that second. Reducing the spacing to 100 ms recovered all nine shots but counted a three-frame flash as two cuts. A local adaptive prototype recovered all nine and rejected the flash. It passed 28 reference tests and the controlled benchmark of 63 cuts and 18 transitions. These are experimental results on known examples. Performance on unseen footage remains unmeasured.

### Milestones and exit criteria

1. **Detect rapid cuts and start the evaluation suite.** Keep short shots when a large part of the picture changes abruptly and holds. Check whether the previous scene returns after a flash, whether successive frames align after a pan, or whether an intermediate frame blends its neighbors.
   - Add a generated montage with the opening timings above, plus flash, pan and dissolve cases. Run `node --test scripts/finishedReference.test.ts` and `node scripts/benchmark-agent.ts --video`. Require all expected cuts, no extras and the existing transition tolerances.
   - On separately annotated footage, pair detections with true cuts one-to-one within one frame at 30 fps. Target at least 95% precision and 95% recall. Report rapid montages, talking heads and screen recordings separately.
2. **Describe each shot.** Build a local storyboard with time ranges, representative frames, subjects, layout, colors and type placement. Mark uncertain estimates and allow split, merge and correction. Every detected shot must be reviewable locally, even with sharing off. Reference stills remain opt-in. Motion requests can use up to 128 selected frames.
3. **Recover movement and timing.** Distinguish camera motion from object motion. Estimate position, scale, easing, transitions and sound onsets. Let creators choose what to match. On known animations, measure position error relative to frame size and timing error in frames. Verify that a fixed logo stays fixed as the background moves and that silent references work.
4. **Generate editable scenes.** Let the agent write a custom animation when existing tools cannot express the request. Mix these scenes with footage, text, images and sound. Let scenes set the [timeline duration](shared/types.ts) even with no recordings. Pass all three creator workflows, including a novel animation and a targeted revision.
5. **Inspect and refine.** Render the proposed edit, compare cut boundaries and key poses with the brief and reference, then revise only failing, unlocked elements. Stop on success, cancellation or a fixed retry budget. Show unresolved differences. Test with a deliberately misplaced logo and a locked neighboring shot.
6. **Run the blind comparison.** Repeat the acceptance test and run the held-out briefs below. Report scores, failures and resource use together. A privacy violation, changed locked content or an edit that cannot reopen or export blocks release regardless of visual score.

### Project and execution requirements

- **Cue owns the project.** Store versioned scenes and layers with stable IDs, timing, source, editable parameters, asset references and random seeds. Preserve existing edits. The same saved scene must reproduce the same frame after seeking or reopening, without another generation request.
- **Keep Remotion for preview and export.** Give both paths the same scene inputs through a rendering interface. Revisit a fork or replacement only when a reproducible rendering limitation blocks a requirement. A flattened reference cannot guarantee recovery of hidden layers, exact fonts or original animation code.
- **Isolate generated code.** Run custom graphics outside the editor and host process with only approved assets and drawing APIs. Deny network, filesystem and host access. Enforce time and memory limits. Test blocked access, missing assets, hangs and cancellation. Preserve the last good edit and identify the affected scene on failure.
- **Respect sharing choices.** Keep reference analysis local by default. Show exactly which measurements and stills will leave the device. Preserve source masks and existing approval rules through retries. Never send protected recordings or silently expand sharing. Keep source media, project files and renders out of Git.

### Evaluation protocol

Run the same Codex model in three separate environments. Pin the model, tool versions and settings for each evaluation.

| Candidate | Setup |
| --- | --- |
| Original launch skill | Run the [pinned launch-video skill](https://github.com/SiddDevZ/launch-video-skill/tree/5c9de60baca51136548053dd3eb51c107647adef) directly in Codex, outside Cue. |
| Remotion | Use a blank project with the [official Remotion skills](https://www.remotion.dev/docs/agents/skills), outside Cue. |
| Cue | Use Cue’s agent, scene editor and export path with the same model. |

Compare all three on logo launch films for Cue and a second brand. Compare Cue and Remotion on broader tasks such as an unfamiliar visual metaphor, recreating an original animation, revising one shot and adapting a landscape edit to portrait. Keep Dusk as a known regression example. Reserve separate briefs and references for the final evaluation.

Use identical briefs, approved inputs, output settings, time limits and revision budgets. Record at least three independent runs per brief and candidate, including failures. Randomize playback order and conceal tool names. Have at least three reviewers score each dimension from 1 to 5. Show anonymized before-and-after results for the same revision request.

| Dimension | Weight | Review question |
| --- | ---: | --- |
| Visual quality | 25% | Is the composition clear, legible and free of artifacts? |
| Prompt adherence | 20% | Did the result follow the brief and preserve explicit constraints? |
| Originality | 20% | Do the visual ideas feel specific to this product? |
| Motion and timing | 15% | Do cuts, movement and sound feel intentional together? |
| Brand or reference fidelity | 10% | Did the chosen style and brand details survive? |
| Editability | 10% | Did the requested change work without disturbing other elements? |

For each completed run, average the reviewers’ ratings per dimension, then apply the weights for a score out of five. Report scores by task alongside completion rate across **all** attempts. Track cut precision and recall, logo drift, sound alignment, unintended changes, time to first preview, export time, token use, cost and corrections. Inspect failures before attributing a difference to the renderer.

**Open decisions.** Which hardware sets the preview and memory budgets? When does sampling at source frame rate improve timing enough to justify its cost? What improvement over each baseline would justify shipping generation beyond preview?

</details>

## Recreate a launch film with a new brand

**Proposed in [issue #48](https://github.com/aaf1007/cue/issues/48).** A creator gives Cue a finished reference and a brand kit. They want to recognize each shot and movement when they play the two films side by side. The [style brief](#acceptance-test-with-the-dusk-launch-film) still lets Cue invent new scenes.

<details>
<summary>Implementation handoff, evidence and frame-by-frame checks</summary>

> Recreate this launch film for Cue. Keep the same shots, framing, animation and sound cues. Replace Dusk’s branding and product content with Cue’s.

Start with the [Dusk film](https://x.com/buildwithsid/status/2136469519929364884), a Cue mark, an editor screenshot, colors and approved copy on an empty timeline. Give only the brief above. The shot notes below are for evaluation. Keep them out of prompts, presets and production code.

### What the comparison showed

- **Automatic style runs.** Replaying three saved answers on [e45481d](https://github.com/aaf1007/cue/commit/e45481de3e777a5bf21b6c9ab97faed045905827) produced 210 frames at 30 fps per take. Each had 27 scheduled scenes and all eight opening cuts. Each answer supplied eight scenes. Cue filled 18 gaps with local artwork and reserved the end title. Seventeen scene definitions were identical across all three takes. All three showed a reel where a plane should fly beside a product panel. In take one, the scheduled cut at 4 seconds left the same editor image on screen. The ending stacked the name below the mark.
- **Hand-directed target.** A separately authored, editable Cue project rendered 422 frames at 60 fps with new artwork and effects. All 26 boundaries showed visible changes on the expected frames. The 25 taps and clicks before the reveal landed within 2 ms of the source attacks. This measures timing only. The project demonstrates rendering capability. A fresh automatic run of the stricter brief is still needed.

### Where to start

1. **Separate the two requests.** Carry a recreation choice from [Motion Studio](src/desktop/MotionStudio.tsx) through the [brief](shared/motionBrief.ts) to the [director](server/motionDirector.ts). Preserve existing style behavior for older projects. Expose assumptions and uncertain shots before approval. A flattened movie leaves some layer boundaries and easing ambiguous.
2. **Plan every shot.** Extend the [storyboard](shared/storyboard.ts) with each subject’s role, relative placement, path, visibility, type changes, camera motion and confidence. Use [local analysis](server/finishedReference.ts) to refine key moments at source timestamps. Map the original mark, product and copy to approved replacements. Preserve the motion and reading time when word lengths differ.
3. **Compile the whole sequence.** Today `motionPrompt` invites new subjects and `launchSequence` fills omitted shots with [local artwork](server/launchArtwork.ts). In recreation, require a plan for every shot, including the ending. Surface unresolved shots instead of silently substituting a default. Keep stable, editable layers through the [isolated compiler](server/sceneCompiler.ts) and [Remotion renderer](remotion/Scene.tsx).
4. **Schedule effects independently.** The [analyzer](server/referenceAudio.ts) already finds the opening and closing attacks and detects no attack at frame 306. The launch path in [`tickTrack`](server/motionFilm.ts) takes interior cut times, losing both ends and adding a click at 306. Use detected events to place original, editable effects. Group the closing texture separately and respect silent references.
5. **Check the rendered result.** Extend [motion review](shared/motionReview.ts) and [export metrics](scripts/eval/metrics.ts) to compare visible transitions, key poses, motion direction and audio against the reference. Report missing and extra events. Retry only unlocked failures within a fixed budget. Leave the last good edit intact on cancel or failure.

### Dusk checkpoints for review

The reference is 1280 × 720 at 60 fps. These are zero-based scene starts. Frame 422 is the exclusive end. Convert timestamps to the output rate once.

```text
0 8 14 20 26 32 38 46 54 64 74 84 94 104 116 130 144 160 178 196 218 240 266 292 306 320 346
```

| Source frames | Check in the Cue version |
| --- | --- |
| 0–115 | The centered mark stays fixed as the environments change. Nine shots start in the first second. The first of eight soft taps lands at frame zero. Seventeen brighter clicks follow from frame 54. |
| 116 and 160 | The mark belongs in the split-screen interface. Later, a plane travels up and right beside the Cue panel. |
| 240 and 266–291 | A visible change at 240 leads into opposing text rows at 266. The rows travel about 141 source pixels in opposite directions. |
| 292–345 | The letter grid flips fill at 296 within the shot. Letters drop out at 306 without a click. The list enters at 320 and advances at 332. |
| 346–421 | A textured hit opens a dark card. The mark slides left while the name appears beside it. The directed Cue version reveals C, u and e at 354, 366 and 382 and settles by 385. |

### Proposed acceptance checks

- From one brief, render 422 frames at 60 fps. Pair all 26 visible boundaries and 25 pre-reveal attacks one-to-one within one output frame, with no extras. Check the final hit separately. Review the landmarks above side by side, including the mark’s position and the shape of each motion. A schedule alone cannot pass.
- Change only shot seven’s background. Verify the other layers, shots and sounds are unchanged. Undo, redo, save, reopen and compare preview with MP4 and MOV exports at the checkpoints.
- Keep measurements local by default. Share only explicitly selected reference stills, up to 128 per motion request. Preserve masks, locked cuts and review permissions on retries. Exclude source frames, audio, words and branding from the output. Keep media and study files outside Git.
- Repeat with a previously unseen, authorized film and another kit. Annotate it independently before generating. Record failed attempts and have reviewers judge the motion and legibility blind. Keep this result separate from the style study.

For a local baseline, run `CUE_DUSK="/path/to/dusk.mp4" node --test scripts/finishedReference.test.ts` and `node scripts/benchmark-agent.ts --video`. The first includes the real opening when the file is supplied. The second covers synthetic cuts and transitions. Both are detector checks. Full recreation requires the rendered comparison above.

</details>

</details>

<details>
<summary>Desktop service contract for graphics engines</summary>

## Timing analyzers

Put this example in `cue-engine.json` at the root of a skill folder. Add an optional `SKILL.md` to supply written guidance in chat. Only an explicit sample or pacing check runs the analyzer.

```json
{
  "api": 1,
  "id": "short-flashes",
  "version": "1.0.0",
  "operation": "analyze-timing",
  "permissions": ["shot-lengths"],
  "source": "({fps, frames}) => frames.flatMap((n, i) => n * 3 < fps ? [{shot: i + 1, flag: 'brief'}] : [])"
}
```

The isolated worker receives only the frame rate and an ordered list of shot lengths. The sample is `{"fps":30,"frames":[45,6,48,135,42]}`. The example returns `[{"shot":2,"flag":"brief"}]`. A result may include one flag per shot, numbered from 1 within the selection. The allowed flags are `brief`, `long`, `faster`, `slower` and `repeated`. Cue supplies the labels and jump targets. Custom text, edit commands, duplicate flags and out-of-range shots fail validation.

For a saved cut, the editor uses playback lengths after speed changes. It excludes protected ranges and rejects overlapping scenes on graphics-only timelines. The analyzer receives no filenames, media, IDs, absolute positions, messages or credentials.

1. Review a sample or install the exact version through the [Skills review flow](#review-and-run).
2. For a new check, POST `{id,version,engineDigest,input:{fps,frames}}` to `/api/desktop/skills/timing/review`. Use a frame rate from 1 to 120 fps, including fractional rates such as 29.97, and 1–256 positive integer frame counts of at most one day each.
3. Confirm the returned input still matches the displayed cut. POST only `{token,approve:true}` to `/api/desktop/skills/timing/run`. The approval expires in five minutes or on first use. Disconnecting stops a run. Disabling, replacing or removing the analyzer revokes access. A retry needs a fresh review.

## Editable graphics engines

The [shot controls in chat](#choose-who-draws-each-shot) and the Skills library use this desktop service contract.

### Try a package

Put `cue-engine.json` at the root of the skill folder. To offer a separate guidance path, include a regular `SKILL.md`. No installation command, JavaScript module loader or system binaries are available to the package.

```json
{
  "api": 1,
  "id": "mosaic",
  "version": "1.0.0",
  "operation": "render-shot",
  "permissions": ["brand"],
  "source": "({accent,seed,width,height}) => ({name:'Mosaic',layers:Array.from({length:9},(_,i)=>({type:'rect',id:'tile-'+i,width:60,height:60,x:width/2+90*(i%3-1),y:height/2+90*(Math.floor(i/3)-1),rotate:(seed+i*10)%90,fill:accent}))})"
}
```

The source is a synchronous expression returning a function. The manifest must fit in a 128 KiB text file. Cue inspects the manifest without evaluating the source. API compatibility describes the contract. Runtime errors can still occur.

### Review and run

All routes below are desktop POSTs under `/api/desktop/`.

1. Send the standard folder or GitHub input to `skills/preview`. Inspect `skill.engine` for the operation, API, permissions, version and digest. If `engineUnavailable` is set, offer only the usable guides. An engine-only package with no compatible operation fails import.
   If the response includes `sample`, show those exact inputs before offering a trial. Send only `{token,engineDigest,approve:true}` to `skills/sample` to get a validated scene. The engine gets one trial per review, even if it fails. A library change or the five-minute expiry invalidates the review.
2. Send `{action:"install",token}` to `skills` for written guides alone. Installing a reviewed engine also requires `engineDigest` from that preview. Updates require `replace` and another review. Chat sends only selected written guidance to the planner.
3. Send a motion request with `project`, `base`, `conversation`, `brief` and a 32-bit unsigned `seed` to `motion/engine-review`. Include `reference` or `motionPreview` when applicable. Omit `skill` for an automatic match or pass the installed skill ID. A missing choice fails without switching to another renderer.
4. Show the returned skill pin, engine version, permissions, complete per-shot `inputs` and output kind. Send only `{token,approve:true}` or `{token,approve:false}` to `motion/engine-run`. Each review lasts five minutes and can be spent once. Another library write revokes it. A changed project or input needs a new review. Disconnecting cancels a run.
5. Review the normal motion proposal. Use the existing motion scope check before applying it as one undoable edit. A preview leaves the saved video untouched.

For a new mixed draft, include `mode:"auto"` or `mode:"prefer"` in the review. The response lists the shots Cue will keep under `cue`, with a reason for each. To reuse a guided schedule, pass the explicit lead’s `skill` ID and the plan’s `previewId` as `guided`. The plan must match the cut, conversation, brief, approved assets and lead revision. This step makes no second model request.

An engine can decline a shot by returning exactly `{"unsupported":true}`. A mixed draft uses the planned drawing or Cue’s local version. If no matching local sketch exists, the preview flags a moving mark for review. Without a mode, the service requests the engine for every shot and fails if any shot is unsupported. Malformed output, crashes and cancellations stop the engine proposal in either mode.

### What crosses the boundary

Every call receives `width`, `height`, `frames`, `fps`, one-based `shot`, `count` and `seed`. The optional `brand` permission adds `brand`, `copy` and `accent`. The `pictures` permission adds only the selected handles, such as `["logo","image1"]`. Use a handle as the `src` of an image layer. The host resolves it after rendering. There is no access to source pixels, paths, other media, reference stills, messages, tools, network, shell or credentials.

Return `{name?,background?,layers}` using Cue's editable scene format. Cue supplies timing and IDs for the shots. Each layer needs its own stable ID. Overlays must leave the background transparent. The host validates the scene, assets, locks and complete edit before returning a proposal. Export uses the compiled layers.

Each shot runs in a disposable QuickJS interpreter inside a worker process. The interpreter has a 16 MiB heap, 256 KiB stack and a one-second interrupt deadline. The worker has a six-second wall limit and the sequence has a 45-second deadline. A result may contain up to 64 KiB of JSON. There is no automatic retry or external renderer.

### Revise an accepted shot

For regeneration, review the same skill and engine revision again with a `revise` brief targeting the whole shot. The saved recipe identifies the skill, pin, digest, original shot index, seed and approved kit settings. It cannot authorize execution. Locked layers prevent regeneration. Timing and unrelated shots stay intact. Local changes such as a background recolor, playback and export work with the engine removed. A different engine version cannot silently replace the original.

For an explicit switch to a different skill, include `skill` and `override:true` in the single-shot review. For local changes, send a revision request with `action` to `motion/renderer`. Use `pin` to remember the current renderer, `cue` to choose Cue, `cue-once` for a temporary preview, `auto` to clear the pin or `redraw` to redraw locally. A pinned skill blocks `redraw`. Each result is still a proposal.

### Test the pinned launch package

Use a local checkout of [launch-video at 5c9de60](https://github.com/SiddDevZ/launch-video-skill/tree/5c9de60baca51136548053dd3eb51c107647adef) with its original license. Supply the repository root. The preparation tool checks the exact bytes of eleven files, bundles three graphics modules in memory and writes a new folder. It leaves the source checkout untouched. No upstream install, film or sound script runs.

```sh
export CUE_LAUNCH_REPO="/path/to/launch-video-skill"
node scripts/prepareLaunchEngine.ts "$CUE_LAUNCH_REPO" /tmp/launch-stock
node --test scripts/prepareLaunchEngine.test.ts
npm run build:desktop
node scripts/check-launch-engine.mjs "$CUE_LAUNCH_REPO"
node scripts/check-launch-engine.mjs "$CUE_LAUNCH_REPO" --chat
```

The output is a normal hybrid folder. The direct GitHub import still offers only written guidance for this upstream revision. The local adapter supplies a separate `launch-stock` engine for full-frame shots. Keep the MIT notice with the prepared package.

| Path | What runs | What stays editable |
| --- | --- | --- |
| Six guides | Cue's planner and launch renderer with a simulated planner reply in the check | The proposed layers, local launch scenes and closing title |
| Local engine | The upstream bars, film-strip, card and front-page builders inside the isolated interpreter | Native groups, shapes, keyframes, text and references to the selected logo and pictures |

Cue schedules the shots. The adapter uses a fixed rotation of builders, approximates type metrics and represents pictures in square boxes. It samples vertical motion at up to 48 points per shot. Canvas effects, browser typography, the original scene selection and film pipeline, and upstream sound routines remain unsupported. No external renderer is invoked.

The headless check uses the same brief and generated kit on both paths. It interrupts the second engine shot, retries from a new review and regenerates one selected shot. It compares a simulated chat recolor with the same local change after engine removal. The timeline applies both proposals, shows the new color, saves two undos and two redos and plays the result. The server then restarts with only loopback traffic permitted and checks a still, the decoded MP4 frame count and representative colors.

The `--chat` run opens the editor in the bundled headless shell with a temporary library. It exercises all three package types, both rendering modes, manual selection, a guided preview, an opening-shot override, removal, recovery, undo and offline export. It substitutes a folder selection and scripted model replies. The local engines run for real. Add `--screens` to save review screenshots under `.cue-review/engines/`.

</details>
