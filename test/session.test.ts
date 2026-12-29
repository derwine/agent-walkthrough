import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { Session } from '../src/core/session';
import { Host, Snapshot, Step } from '../src/core/types';
import { assertWritable, safeRelative } from '../src/core/paths';
import { buildOptions, readAllowed } from '../src/agent/claude';
import { DemoAgent } from '../src/agent/demo';

class Fake implements Host {
  files = new Map<string, string>();
  answers: string[] = [];
  onReplace?: () => void;
  snapshot?: Snapshot;
  async read(f: string) { return this.files.get(f) ?? null; }
  async create(f: string) { this.files.set(f, ''); }
  async replace(f: string, a: number, b: number, t: string) {
    const s = this.files.get(f)!;
    this.files.set(f, s.slice(0, a) + t + s.slice(b));
    this.onReplace?.();
  }
  async delete(f: string) { this.files.delete(f); }
  async save() {}
  async show() {}
  narrate(_s: Step) {}
  reverted(_s: Step) {}
  answer(t: string) { this.answers.push(t); }
  async runTests() { return { ran: true, passed: true, output: 'ok' }; }
  changed(s: Snapshot) { this.snapshot = s; }
}

const make = (advance: 'auto' | 'manual' = 'auto') => {
  const host = new Fake();
  const session = new Session(host, { root: '/w', advance: () => advance, tickMs: 0, readMs: 0 });
  return { host, session };
};
const approve = async (session: Session) => {
  const p = session.proposePlan('s', ['a']);
  await tick();
  session.approvePlan();
  await p;
};
const tick = () => new Promise((r) => setTimeout(r, 5));
const edit = (oldText: string, newText: string, file = 'a.js') => ({ file, oldText, newText, what: 'w', why: 'y' });

test('no edit before the plan is approved', async () => {
  const { host, session } = make();
  assert.match(await session.applyStep(edit('', 'x')), /not approved/);
  assert.equal(host.files.size, 0);
});

test('applies, then reverts a created file and an edit', async () => {
  const { host, session } = make();
  await approve(session);
  await session.applyStep(edit('', 'hello world\n'));
  await session.applyStep(edit('world', 'there, friend'));
  assert.equal(host.files.get('a.js'), 'hello there, friend\n');
  assert.ok(await session.back());
  assert.equal(host.files.get('a.js'), 'hello world\n');
  session.resume();
  assert.ok(await session.back());
  assert.equal(host.files.has('a.js'), false);
});

test('deletion step', async () => {
  const { host, session } = make();
  host.files.set('a.js', 'abc def ghi');
  await approve(session);
  await session.applyStep(edit(' def', ''));
  assert.equal(host.files.get('a.js'), 'abc ghi');
});

test('interrupt mid-typing, answer, then continue', async () => {
  const { host, session } = make();
  host.files.set('a.js', '<old>');
  await approve(session);
  host.onReplace = () => { host.onReplace = undefined; session.interrupt(); };
  const step = session.applyStep(edit('old', 'a much longer replacement'));
  await tick();
  const partial = host.files.get('a.js')!;
  assert.notEqual(partial, '<a much longer replacement>');
  session.submit('question', 'why?');
  assert.match(await step, /partly typed/);
  assert.equal(host.files.get('a.js'), partial);
  assert.match(await session.applyStep(edit('<', '[')), /unfinished/);
  const answered = session.answer('because');
  await tick();
  session.resume();
  assert.match(await answered, /continue_step/);
  await session.continueStep();
  assert.equal(host.files.get('a.js'), '<a much longer replacement>');
  assert.deepEqual(host.answers, ['because']);
});

test('discard restores an interrupted step', async () => {
  const { host, session } = make();
  host.files.set('a.js', '<old>');
  await approve(session);
  host.onReplace = () => { host.onReplace = undefined; session.submit('redirect', 'no'); };
  await session.applyStep(edit('old', 'a much longer replacement'));
  await session.discardStep();
  assert.equal(host.files.get('a.js'), '<old>');
});

test("a user's edit during a step is never overwritten", async () => {
  const { host, session } = make();
  host.files.set('a.js', '<old>');
  await approve(session);
  host.onReplace = () => { host.onReplace = undefined; host.files.set('a.js', 'USER ' + host.files.get('a.js')); };
  assert.match(await session.applyStep(edit('old', 'a much longer replacement')), /user edited/);
  assert.ok(host.files.get('a.js')!.startsWith('USER '));
});

test('step back keeps later user edits, or refuses', async () => {
  const { host, session } = make();
  host.files.set('a.js', 'one two three');
  await approve(session);
  await session.applyStep(edit('two', 'TWO'));
  host.files.set('a.js', 'mine one TWO three');
  assert.ok(await session.back());
  assert.equal(host.files.get('a.js'), 'mine one two three');
  session.resume();
  await session.applyStep(edit('two', 'TWO'));
  host.files.set('a.js', 'rewritten');
  assert.equal(await session.back(), false);
  assert.equal(host.files.get('a.js'), 'rewritten');
});

test('manual mode waits; pause holds typing; finish needs tests', async () => {
  const { host, session } = make('manual');
  host.files.set('a.js', 'x');
  await approve(session);
  session.pause();
  let done = false;
  const step = session.applyStep(edit('x', 'yz')).then(() => (done = true));
  await tick();
  assert.equal(host.files.get('a.js'), 'x');
  session.resume();
  await tick();
  assert.equal(host.files.get('a.js'), 'yz');
  assert.equal(done, false);
  session.next();
  await step;
  assert.match(await session.finish('s'), /run_tests/);
  await session.runTests();
  assert.match(await session.finish('s'), /Done/);
});

test('ambiguous or missing anchors are rejected', async () => {
  const { host, session } = make();
  host.files.set('a.js', 'aa aa');
  await approve(session);
  assert.match(await session.applyStep(edit('aa', 'b')), /more than once/);
  assert.match(await session.applyStep(edit('zz', 'b')), /not found/);
});

test('cancel rejects a waiting tool call', async () => {
  const { session } = make();
  const p = session.proposePlan('s', ['a']);
  await tick();
  session.cancel();
  await assert.rejects(p, /stopped/);
});

test('stopping mid-step restores the file', async () => {
  const { host, session } = make();
  host.files.set('a.js', '<old>');
  await approve(session);
  host.onReplace = () => { host.onReplace = undefined; session.cancel(); };
  await assert.rejects(session.applyStep(edit('old', 'a much longer replacement')), /stopped/);
  await tick();
  assert.equal(host.files.get('a.js'), '<old>');
});

test('paths stay inside the workspace and away from protected folders', () => {
  assert.throws(() => safeRelative('/w', '../etc/passwd'));
  assert.throws(() => safeRelative('/w', '/etc/passwd'));
  assert.equal(safeRelative('/w', 'src/..x'), 'src/..x');
  for (const p of ['.git/config', '.vscode/tasks.json', '.GIT./x', 'node_modules/a.js']) assert.throws(() => assertWritable(p));
});

test('the agent can only read inside the workspace', () => {
  assert.ok(readAllowed('/w', 'Read', { file_path: '/w/a.js' }));
  assert.ok(readAllowed('/w', 'Grep', { pattern: 'class\\s+Foo', path: 'src' }));
  assert.ok(readAllowed('/w', 'Glob', { pattern: '**/*.ts' }));
  assert.equal(readAllowed('/w', 'Read', { file_path: '/etc/passwd' }), false);
  assert.equal(readAllowed('/w', 'Glob', { pattern: '../**' }), false);
  assert.equal(readAllowed('/w', 'Grep', { path: '~/.ssh' }), false);
  assert.equal(readAllowed('/w', 'Glob', { pattern: '/etc/(x)*' }), false);
  assert.equal(readAllowed('/w', 'Glob', { pattern: '{..,a}/*' }), false);
});

test('the SDK gets no tool that can write or run commands', async () => {
  const { session } = make();
  const options = buildOptions('/w', 'claude', session, new AbortController());
  assert.deepEqual(options.tools, ['Read', 'Glob', 'Grep']);
  assert.ok(options.allowedTools!.every((t) => t.startsWith('mcp__walkthrough__')));
  const hook = options.hooks!.PreToolUse![0].hooks[0];
  const result: any = await hook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: {} } as any, undefined, {} as any);
  assert.equal(result.hookSpecificOutput.permissionDecision, 'deny');
});

test('the demo runs end to end', async () => {
  const { host, session } = make();
  const run = new DemoAgent().run('demo', session);
  await tick();
  session.approvePlan();
  await run;
  assert.equal(session.state, 'done');
  assert.match(host.files.get('walkthrough-demo/inventory.js')!, /reserve\(sku, qty\)/);
});
