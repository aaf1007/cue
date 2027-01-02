// No original timecodes or identifiers. Shot numbers start at one inside the approved range.
export type TimingManifest = {
  api:1;
  id:string;
  version:string;
  operation:'analyze-timing';
  permissions:['shot-lengths'];
};
export type TimingInput = {fps:number; frames:number[]};
export const timingLimit = 256;
export const timingFlags = ['brief','long','faster','slower','repeated'] as const;
export type TimingNote = {shot:number; flag:typeof timingFlags[number]};
export const timingSample:TimingInput = {fps:30,frames:[45,6,48,135,42]};
