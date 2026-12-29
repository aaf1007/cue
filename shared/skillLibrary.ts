export type SkillImport =
  | {github: string}
  | {folder: string; files: {path: string; text?: string}[]};

export type SkillPackage = {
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

export type InstalledSkill = SkillPackage & {enabled: boolean; canRollback: boolean};
