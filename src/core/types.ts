export type Phase = 'Understand' | 'Plan' | 'Implement' | 'Verify' | 'Review';
export const PHASES: Phase[] = ['Understand', 'Plan', 'Implement', 'Verify', 'Review'];

export type RunState = 'idle' | 'running' | 'paused' | 'interrupted' | 'awaiting-approval' | 'answered' | 'done';

export interface StepInput {
  file: string;
  oldText: string;
  newText: string;
  what: string;
  why: string;
}

export interface Step extends StepInput {
  id: number;
  status: 'typing' | 'applied' | 'reverted';
  /** Whole-file content before and after the step. */
  before: string;
  after: string;
  created: boolean;
  /** Offset of the edit in the file. */
  start: number;
}

export interface Snapshot {
  phase: Phase;
  state: RunState;
  summary: string;
  plan: string[];
  steps: Array<Pick<Step, 'id' | 'file' | 'what' | 'why' | 'status'>>;
  message: string;
  speed: number;
}

/** Everything the session needs from the editor. Text always uses "\n" line endings. */
export interface Host {
  read(file: string): Promise<string | null>;
  create(file: string): Promise<void>;
  replace(file: string, start: number, end: number, text: string): Promise<void>;
  delete(file: string): Promise<void>;
  save(file: string): Promise<void>;
  show(step: Step, endOffset: number): Promise<void>;
  narrate(step: Step, endOffset: number): void;
  reverted(step: Step): void;
  answer(text: string): void;
  runTests(): Promise<{ ran: boolean; passed: boolean; output: string }>;
  changed(snapshot: Snapshot): void;
}
