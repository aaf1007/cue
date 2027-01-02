export const github = 'https://github.com/aaf1007/cue';
// A branch can move ahead of the signed preview available to download.
const version = '0.4.0';
export const installer = `${github}/releases/download/v${version}/Cue-${version}-arm64.dmg`;
export const requirements = 'Public beta · macOS 26 or later · Apple silicon';

export type EditorView = 'storyboard' | 'timeline';
export type Feature = 'direct' | 'trim' | 'draw' | 'skills';

export const shots = [
  {name: 'Arrival', src: 'media/arrival.webp', storyboard: 'media/arrival-storyboard.webp', frames: 105, description: 'A surfer carrying a board across the beach at sunset.'},
  {name: 'Paddle', src: 'media/paddle.webp', storyboard: 'media/paddle-storyboard.webp', frames: 60, description: 'An overhead view of a surfer paddling into the waves.'},
  {name: 'Swell', src: 'media/swell.webp', storyboard: 'media/storyboard.webp', frames: 105, description: 'A surfer carving a turn on a wave in the evening sun.'},
] as const;
export type ShotName = (typeof shots)[number]['name'];

export const movies = {
  film: {
    title: 'Cue — Cut by feel', src: 'media/Cue-Desktop.mp4', poster: 'media/film.webp',
    description: 'Cue’s logo appears among printed clouds, stickers and a pixel sunset. An editor asks Cue to hold a wave. The surfer’s shot appears on the timeline. The final title reads “Cut by feel. Edit in your own words.” The sound is a series of clicks and pops.',
  },
  demo: {
    title: 'Cue — Storyboard to timeline', src: 'media/Cue-edit.mp4', poster: 'media/storyboard.webp',
    description: 'A silent recording of Cue using a sample surf diary and a scripted conversation. The editor selects a sunset, paddling and a ride in the storyboard, then opens the same ride on the timeline.',
  },
} as const;
