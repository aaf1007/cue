// Internal handoff between the desktop importer and the library writer. Never an IPC payload.
export type ImportedProject = {
  stage: string;
  id: string;
  title: string;
  hashes: Map<string, string>;
  // Recordings that may show the same footage under other names. Only matching hashes prove that two are identical.
  related: [string, string][];
  // Recordings that a saved cut plays and that couldn't be copied.
  missingSources: string[];
  verifyStage: () => Promise<void>;
  // The same check on each copied file, wherever the stage is by then.
  verifyCopies: (folder: string) => Promise<void>;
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

// What the last launch did about imports that were interrupted. `name` is a folder in the library.
export type ImportRecovery = {
  removed: string[];
  finished: string[];
  left: {name: string; message: string}[];
};
