// The voices text can be read in: Kokoro's English ones, best first in each group.
export const VOICES: {group: string; names: string[]}[] = [
  {group: 'American, woman', names: ['af_heart', 'af_bella', 'af_nicole', 'af_aoede', 'af_kore', 'af_sarah', 'af_nova', 'af_sky', 'af_alloy', 'af_jessica', 'af_river']},
  {group: 'American, man', names: ['am_michael', 'am_fenrir', 'am_puck', 'am_echo', 'am_eric', 'am_liam', 'am_onyx', 'am_adam', 'am_santa']},
  {group: 'British, woman', names: ['bf_emma', 'bf_isabella', 'bf_alice', 'bf_lily']},
  {group: 'British, man', names: ['bm_george', 'bm_fable', 'bm_lewis', 'bm_daniel']},
];
export const voiceName = (voice: string): string => voice[3].toUpperCase() + voice.slice(4);
export const isVoice = (voice: unknown): voice is string => VOICES.some(({names}) => names.includes(voice as string));

export const SPEECH = {letters: 2000, slowest: 0.7, fastest: 1.4}; // what one reading takes

// The model that reads: not here until the creator asks for it.
export type VoiceModel = {state: 'missing' | 'downloading' | 'ready'; done: number; total: number; error?: string}; // bytes
