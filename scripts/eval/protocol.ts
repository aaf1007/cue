// Only this request crosses the adapter boundary. Labels, future prompts and
// scoring annotations stay with the evaluator.
export type EvalRequest = {
  phase: 'initial' | 'revision';
  prompt: string;
  model: string;
  effort: string;
  workDir: string;
  assetsDir: string;
  reference?: string;
  stills?: string[];
  width: number;
  height: number;
  fps: number;
  duration: number;
  output: string;
  timeoutMs: number;
};

export type EvalTelemetry = {
  tokens?: number;
  inputTokens?: number;
  cachedTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  firstPreviewMs?: number;
  previewSource?: 'preview' | 'export';
  authoringMs?: number;
  exportMs?: number;
  corrections?: number;
  blockers?: string[];
};

export type Arm = 'cue' | 'launch' | 'remotion';
export type Brief = Pick<EvalRequest, 'prompt' | 'width' | 'height' | 'fps' | 'duration' | 'reference' | 'stills'> & {
  id: string;
  scope: 'launch' | 'general';
  heldOut: boolean;
  revision: string;
  assets: string[];
  expected?: {
    // Zero-based output frames, with an exclusive end. Frame zero is not a cut.
    cuts?: number[];
    ticks?: number[];
    throughFrame?: number;
    logoColor?: string;
    editableFrames?: [number, number];
    preserveAudio?: boolean;
  };
};

export type Study = Pick<EvalRequest, 'model' | 'effort' | 'timeoutMs'> & {
  seed: number;
  repeats: number;
  reviewers: number;
  briefs: Brief[];
  usdPerMillion?: {input: number; cached: number; output: number};
};

export class StudyError extends Error {}
