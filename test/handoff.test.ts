import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { buildReport, readHandoffPlan, STATUS_FILE, writeStatus } from '../src/core/handoff';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wt-handoff-'));

test('reads a plan file and refuses odd ones', () => {
  const dir = tmp();
  const plan = path.join(dir, 'plan.md');
  fs.writeFileSync(plan, '# Plan\nDo it');
  assert.equal(readHandoffPlan(plan).text, '# Plan\nDo it');
  assert.throws(() => readHandoffPlan('plan.md'), /absolute/);
  assert.throws(() => readHandoffPlan(path.join(dir, 'missing.md')));
  fs.writeFileSync(path.join(dir, 'a.sh'), 'rm -rf /');
  assert.throws(() => readHandoffPlan(path.join(dir, 'a.sh')), /\.md or \.txt/);
  fs.writeFileSync(path.join(dir, 'empty.md'), '  \n');
  assert.throws(() => readHandoffPlan(path.join(dir, 'empty.md')), /empty/);
  fs.writeFileSync(path.join(dir, 'big.md'), 'x'.repeat(201 * 1024));
  assert.throws(() => readHandoffPlan(path.join(dir, 'big.md')), /200 KB/);
});

test('writes the status file next to the plan', () => {
  const dir = tmp();
  const snap = { phase: 'Review', state: 'done', summary: '', plan: [], message: 'All done', speed: 1,
    steps: [{ id: 1, file: 'a.js', what: 'Fix', why: 'because', status: 'applied' }] } as const;
  writeStatus(path.join(dir, 'plan.md'), buildReport(snap as never, 'done'));
  const report = JSON.parse(fs.readFileSync(path.join(dir, STATUS_FILE), 'utf8'));
  assert.equal(report.outcome, 'done');
  assert.deepEqual(report.steps, [{ id: 1, file: 'a.js', what: 'Fix', status: 'applied' }]);
  assert.equal(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp')).length, 0);
});

import { parseStartQuery, pendingFor } from '../src/core/handoff';
import { Session } from '../src/core/session';

test('parses a start link and guards the folder', () => {
  const dir = tmp();
  const plan = path.join(dir, 'plan.md');
  fs.writeFileSync(plan, 'x');
  const q = (o: Record<string, string>) => new URLSearchParams({ plan, ...o }).toString();
  assert.equal(parseStartQuery(q({})).approved, false);
  const r = parseStartQuery(q({ folder: path.join(dir, 'new', 'proj'), approved: '1' }));
  assert.equal(r.approved, true);
  assert.equal(r.folder, path.join(dir, 'new', 'proj'));
  assert.throws(() => parseStartQuery(q({ folder: 'rel/dir' })), /absolute/);
  assert.throws(() => parseStartQuery(q({ folder: '/' })), /project folder/);
  assert.throws(() => parseStartQuery(q({ folder: os.homedir() })), /project folder/);
  assert.throws(() => parseStartQuery(q({ folder: plan })), /is a file/);
});

test('a pending start only matches its own folder and expires', () => {
  const dir = tmp();
  const p = { plan: 'p', folder: dir, approved: true, at: 1000 };
  assert.equal(pendingFor(p, dir, 2000), p);
  assert.equal(pendingFor(p, os.tmpdir(), 2000), undefined);
  assert.equal(pendingFor(p, dir, 1000 + 6 * 60_000), undefined);
  assert.equal(pendingFor(undefined, dir), undefined);
});

test('a pre-approved plan is accepted once without asking', async () => {
  const host: any = { changed() {}, read: async () => null };
  const s = new Session(host, { root: '/w', advance: () => 'auto', preapproved: true });
  assert.match(await s.proposePlan('s', ['a']), /already approved/);
  assert.equal(s.state, 'running');
  const again = s.proposePlan('s', ['b']);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(s.state, 'awaiting-approval');
  s.approvePlan();
  await again;
});
