import type {TimingManifest} from './timingAnalysis.ts';

export type SkillImport =
  | {github: string}
  | {folder: string; files: {path: string; text?: string}[]};

export type EngineManifest = {
  api: 1;
  id: string;
  version: string;
  operation: 'render-shot';
  permissions: ('brand' | 'pictures')[];
};

export type SkillPackage = {
  release?: {publisher: string; version: string; digest: string};
  engine?: (EngineManifest | TimingManifest) & {digest: string};
  engineUnavailable?: string;
  id: string;
  name: string;
  description: string;
  version: string;
  source: string;
  license?: string;
  files: string[];
  tools: string[];
  access: string[];
  omitted: string[];
  instructions: string;
};

export type InstalledSkill = SkillPackage & {enabled: boolean; canRollback: boolean; blocked?:string};
