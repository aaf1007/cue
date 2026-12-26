// Internal handoff between the desktop importer and the library writer. Never an IPC payload.
export type ImportedProject = {
  stage: string;
  id: string;
  title: string;
  hashes: Map<string, string>;
  verifyStage: () => Promise<void>;
};

// Something in the original that couldn't come across whole. `file` is relative to the project folder.
export type ImportWarning = {file: string; message: string};

export type MigrationResult = {
  projectId: string;
  videoId: string;
  media: number;
  comments: number;
  versions: number;
  keptCuts: number;
  exports: number;
  warnings: ImportWarning[];
};
