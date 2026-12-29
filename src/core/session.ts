import { assertWritable, safeRelative } from './paths';
import { Host, Phase, RunState, Snapshot, Step, StepInput } from './types';

export class Cancelled extends Error {
  constructor() { super('The walkthrough was stopped.'); }
}

export interface Options {
  root: string;
  /** "auto" moves on after a reading pause; "manual" waits for Step Forward. */
  advance: () => 'auto' | 'manual';
  /** Delay between typed chunks and reading pause, in ms at 1x. */
  tickMs?: number;
  readMs?: number;
  /** The plan was already approved elsewhere: the first propose_plan is accepted without asking. */
  preapproved?: boolean;
}

interface UserMessage { kind: 'question' | 'redirect'; text: string }

/**
 * Owns pacing, pause state and step history. The agent only reaches the files through these
 * methods; each returns the text that is sent back to the agent.
 */
export class Session {
  phase: Phase = 'Understand';
  state: RunState = 'running';
  speed = 1;
  readonly steps: Step[] = [];
  private plan: string[] = [];
  private summary = '';
  private message = 'Reading the ticket';
  private approved = false;
  private partial?: Step;
  private inbox: UserMessage[] = [];
  private notes: string[] = [];
  private cancelled = false;
  private skip = false;
  private forward = false;
  private testsStale = false;
  private approval?: (r: { ok: boolean; feedback: string }) => void;
  private waiters = new Set<() => void>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private host: Host, private opts: Options) {}

  // ---- agent side -------------------------------------------------------

  proposePlan(summary: string, items: string[]): Promise<string> {
    return this.serial(async () => {
      if (this.partial) return this.partialError();
      this.approved = false;
      this.summary = summary;
      this.plan = items;
      if (this.opts.preapproved) {
        // Only the first plan: a later one follows a redirect, and the user should see that.
        this.opts.preapproved = false;
        this.approved = true;
        this.phase = 'Implement';
        this.message = 'Plan was approved before the walkthrough started';
        this.emit();
        return this.withNotes('The user already approved this plan before the walkthrough started. Apply it with apply_step, one small change at a time.');
      }
      this.phase = 'Plan';
      this.state = 'awaiting-approval';
      this.message = 'Waiting for you to approve the plan';
      const reply = new Promise<{ ok: boolean; feedback: string }>((r) => (this.approval = r));
      this.emit();
      const { ok, feedback } = await reply;
      this.approval = undefined;
      if (this.cancelled) throw new Cancelled();
      this.approved = ok;
      this.state = 'running';
      this.phase = ok ? 'Implement' : 'Plan';
      this.message = ok ? 'Plan approved' : 'Revising the plan';
      this.emit();
      return this.withNotes(ok
        ? 'The user approved the plan. Apply it with apply_step, one small change at a time.'
        : `The user did not approve the plan. Their feedback: ${feedback || '(none)'}. Call propose_plan again.`);
    });
  }

  applyStep(input: StepInput): Promise<string> {
    return this.serial(async () => {
      const waiting = this.takeMessage();
      if (waiting) return `Nothing was changed. ${waiting}`;
      if (!this.approved) return 'Rejected: the user has not approved a plan. Call propose_plan first.';
      if (this.partial) return this.partialError();

      const file = safeRelative(this.opts.root, input.file);
      assertWritable(file);
      const current = await this.host.read(file);
      const oldText = input.oldText.replace(/\r\n/g, '\n');
      const newText = input.newText.replace(/\r\n/g, '\n');
      let start = 0;
      if (current === null) {
        if (oldText) return `Rejected: ${file} does not exist. Use an empty oldText to create it.`;
      } else if (!oldText) {
        if (current) return `Rejected: ${file} already exists. Give the exact oldText to replace.`;
      } else {
        start = current.indexOf(oldText);
        if (start < 0) return `Rejected: oldText was not found in ${file}. Read the file again.`;
        if (current.indexOf(oldText, start + 1) >= 0) return 'Rejected: oldText matches more than once. Include more surrounding lines.';
      }
      const before = current ?? '';
      const after = before.slice(0, start) + newText + before.slice(start + oldText.length);
      if (current !== null && before === after) return 'Rejected: this step changes nothing.';

      const step: Step = {
        ...input, file, oldText, newText, id: this.steps.length + 1,
        status: 'typing', before, after, created: current === null, start,
      };
      this.steps.push(step);
      this.partial = step;
      this.phase = 'Implement';
      this.message = step.what;
      this.testsStale = true;
      if (step.created) await this.host.create(file);
      await this.host.show(step, start + oldText.length);
      this.host.narrate(step, start + oldText.length);
      this.emit();
      return this.type(step);
    });
  }

  continueStep(): Promise<string> {
    return this.serial(async () => {
      const waiting = this.takeMessage();
      if (waiting) return waiting;
      return this.partial ? this.type(this.partial) : 'There is no unfinished step.';
    });
  }

  discardStep(): Promise<string> {
    return this.serial(async () => {
      if (!this.partial) return 'There is no unfinished step.';
      const ok = await this.revert(this.partial);
      return this.withNotes(ok ? 'The unfinished step was reverted.' : 'Could not revert: the user edited the file. Read it again.');
    });
  }

  answer(text: string): Promise<string> {
    return this.serial(async () => {
      this.host.answer(text);
      this.message = text;
      this.state = 'answered';
      this.emit();
      await this.until(() => this.state !== 'answered' && this.state !== 'interrupted' && this.state !== 'paused');
      return this.takeMessage() ?? this.withNotes(this.partial
        ? 'The user resumed. Call continue_step to finish the current step.'
        : 'The user resumed. Carry on with the plan.');
    });
  }

  runTests(): Promise<string> {
    return this.serial(async () => {
      const waiting = this.takeMessage();
      if (waiting) return `Tests were not run. ${waiting}`;
      if (this.partial) return this.partialError();
      this.phase = 'Verify';
      this.message = 'Running tests';
      this.emit();
      const r = await this.host.runTests();
      if (this.cancelled) throw new Cancelled();
      this.testsStale = false;
      this.message = !r.ran ? 'Tests were not run' : r.passed ? 'Tests passed' : 'Tests failed';
      this.emit();
      return this.withNotes(`${this.message}.\n${r.output}`);
    });
  }

  finish(summary: string): Promise<string> {
    return this.serial(async () => {
      const waiting = this.takeMessage();
      if (waiting) return waiting;
      if (this.partial) return this.partialError();
      if (this.testsStale) return 'Rejected: files changed since the last test run. Call run_tests first.';
      this.phase = 'Review';
      this.state = 'done';
      this.message = summary;
      this.emit();
      return 'Done. End your turn now.';
    });
  }

  // ---- user side --------------------------------------------------------

  approvePlan(): void { this.approval?.({ ok: true, feedback: '' }); }
  rejectPlan(feedback: string): void { this.approval?.({ ok: false, feedback }); }

  pause(): void { if (this.state === 'running') this.setState('paused'); }
  interrupt(): void { if (this.state === 'running' || this.state === 'paused' || this.state === 'answered') this.setState('interrupted'); }
  resume(): void { if (this.state === 'paused' || this.state === 'interrupted' || this.state === 'answered') this.setState('running'); }

  /** Ask a question or change direction. Delivered to the agent at its current or next tool call. */
  submit(kind: UserMessage['kind'], text: string): void {
    if (!text.trim() || this.state === 'done') return;
    if (this.approval) { this.approval({ ok: false, feedback: `${kind}: ${text}` }); return; }
    this.inbox.push({ kind, text: text.trim() });
    this.message = kind === 'question' ? 'Thinking about your question' : 'Changing direction';
    this.setState('running');
  }

  next(): void {
    if (this.state === 'awaiting-approval') return;
    if (this.partial) this.skip = true; else this.forward = true;
    if (this.state !== 'done') this.setState('running');
  }

  /** Reverts the latest step. Only while nothing is being typed, so it pauses first. */
  async back(): Promise<boolean> {
    this.pause();
    await new Promise((r) => setImmediate(r));
    const step = [...this.steps].reverse().find((s) => s.status !== 'reverted');
    if (!step) return false;
    const ok = await this.revert(step);
    if (ok) {
      this.notes.push(`The user reverted step ${step.id} (${step.what}) in ${step.file}. Do not assume it is there; ask or revise the plan.`);
      this.testsStale = true;
      this.message = `Reverted step ${step.id}`;
    } else {
      this.message = `Kept step ${step.id}: the file has other changes, so reverting could lose your work.`;
    }
    this.emit();
    return ok;
  }

  cancel(): void {
    this.cancelled = true;
    this.approval?.({ ok: false, feedback: '' });
    this.state = 'idle';
    this.message = 'Stopped';
    // Do not leave a half-typed edit behind.
    void this.queue.then(() => (this.partial ? this.revert(this.partial) : false));
    this.wake();
    this.emit();
  }

  snapshot(): Snapshot {
    return {
      phase: this.phase, state: this.state, summary: this.summary, plan: this.plan, message: this.message, speed: this.speed,
      steps: this.steps.map(({ id, file, what, why, status }) => ({ id, file, what, why, status })),
    };
  }

  // ---- internals --------------------------------------------------------

  private async type(step: Step): Promise<string> {
    const { newText, start, before } = step;
    const tail = before.slice(start + step.oldText.length);
    const head = before.slice(0, start);
    const chunk = Math.max(2, Math.ceil(newText.length / 300));
    let expected = await this.host.read(step.file);
    // Progress is derived from the file: untouched, or head + a prefix of newText + tail.
    let typed = -1;
    if (expected !== null && expected !== before && expected.startsWith(head) && expected.endsWith(tail)) {
      const middle = expected.slice(head.length, expected.length - tail.length);
      if (newText.startsWith(middle)) typed = middle.length;
    }
    if (typed < 0 && expected !== before) return this.conflict(step);

    while (typed < newText.length) {
      const stop = await this.gate(this.skip ? 0 : this.opts.tickMs ?? 30);
      if (stop) return `${stop}\nStep ${step.id} is only partly typed. Use continue_step to finish it or discard_step to revert it.`;
      if (step.status === 'reverted') return this.withNotes(`Step ${step.id} was reverted before it finished.`);
      if ((await this.host.read(step.file)) !== expected) return this.conflict(step);
      const from = Math.max(typed, 0);
      const to = this.skip ? newText.length : Math.min(newText.length, from + chunk);
      // The first chunk also removes the old text.
      const end = typed < 0 ? start + step.oldText.length : start + from;
      await this.host.replace(step.file, start + from, end, newText.slice(from, to));
      typed = to;
      // Keep the highlight on the line being typed (once per new line).
      if (newText.slice(from, to).includes('\n')) this.host.narrate(step, start + to);
      expected = head + newText.slice(0, to) + tail;
    }
    if (typed < 0 || (newText.length === 0 && expected === before)) {
      await this.host.replace(step.file, start, start + step.oldText.length, '');
    }

    await this.host.save(step.file);
    step.after = (await this.host.read(step.file)) ?? step.after; // format on save may have changed it
    step.status = 'applied';
    this.partial = undefined;
    this.skip = false;
    this.host.narrate(step, start + newText.length);
    this.emit();
    const stop = await this.hold();
    const done = `Step ${step.id} is applied to ${step.file}.`;
    return stop ? `${done}\n${stop}` : this.withNotes(done);
  }

  /** The user's own edit wins: stop and make the agent read again. */
  private conflict(step: Step): string {
    step.status = 'reverted';
    this.partial = undefined;
    this.skip = false;
    this.testsStale = true;
    this.message = `${step.file} changed while step ${step.id} was in progress. Nothing was overwritten.`;
    this.emit();
    return this.withNotes(`Stopped: the user edited ${step.file} during the step. Part of your change may be in the file. Read it again before continuing.`);
  }

  private async revert(step: Step): Promise<boolean> {
    const now = await this.host.read(step.file);
    if (now === null) return false;
    const { start, before, oldText, newText } = step;
    const tail = before.slice(start + oldText.length);
    let untouched = now === step.after;
    if (!untouched && step.status === 'typing') {
      const head = before.slice(0, start);
      untouched = now === before || (now.startsWith(head) && now.endsWith(tail) &&
        newText.startsWith(now.slice(head.length, now.length - tail.length)));
    }
    if (untouched) {
      if (step.created) await this.host.delete(step.file);
      else { await this.host.replace(step.file, 0, now.length, before); await this.host.save(step.file); }
    } else {
      // Other edits exist: only undo if this step's text is still there exactly once.
      const at = newText ? now.indexOf(newText) : -1;
      if (step.created || at < 0 || now.indexOf(newText, at + 1) >= 0) return false;
      await this.host.replace(step.file, at, at + newText.length, oldText);
      await this.host.save(step.file);
    }
    step.status = 'reverted';
    if (this.partial === step) this.partial = undefined;
    this.host.reverted(step);
    this.emit();
    return true;
  }

  /** Waits one tick while running. Returns a message for the agent if the user sent one. */
  private async gate(ms: number): Promise<string | undefined> {
    if (ms) await this.sleep(ms / this.speed);
    await this.until(() => this.state === 'running' || this.inbox.length > 0);
    return this.takeMessage();
  }

  /** Reading time after a step. */
  private async hold(): Promise<string | undefined> {
    this.forward = false;
    let left = this.opts.readMs ?? 4000;
    while (!this.forward && (this.opts.advance() === 'manual' || left > 0)) {
      const stop = await this.gate(100);
      if (stop) return stop;
      left -= 100 * this.speed;
    }
    return this.gate(0);
  }

  private takeMessage(): string | undefined {
    if (this.cancelled) throw new Cancelled();
    const m = this.inbox.shift();
    if (!m) return undefined;
    const how = m.kind === 'question'
      ? 'Reply with the answer tool. Do not change any files to answer.'
      : 'Call propose_plan with a revised plan that says which finished steps need rework.';
    return this.withNotes(`The user interrupted with a ${m.kind}: ${JSON.stringify(m.text)}. ${how}`);
  }

  private withNotes(text: string): string {
    return [text, ...this.notes.splice(0)].join('\n');
  }

  private partialError(): string {
    return 'Rejected: a step is unfinished. Call continue_step or discard_step first.';
  }

  private setState(s: RunState): void {
    this.state = s;
    this.wake();
    this.emit();
  }

  private emit(): void { this.host.changed(this.snapshot()); }
  private wake(): void { for (const w of [...this.waiters]) w(); }

  private async until(ready: () => boolean): Promise<void> {
    while (!this.cancelled && !ready()) {
      await new Promise<void>((resolve) => {
        const w = () => { this.waiters.delete(w); resolve(); };
        this.waiters.add(w);
      });
    }
    if (this.cancelled) throw new Cancelled();
  }

  private sleep(ms: number): Promise<void> { return new Promise((r) => setTimeout(r, ms)); }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(() => { if (this.cancelled) throw new Cancelled(); return fn(); });
    this.queue = run.catch(() => undefined);
    return run;
  }
}
