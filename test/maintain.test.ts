import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runSuites } from '../src/runner.ts';
import { loadSuites } from '../src/suite.ts';
import { loadRun } from '../src/store.ts';
import { analyze, archive, formatPrune, restore } from '../src/prune.ts';
import { discover } from '../src/discover.ts';
import { countUsage, scanUsage } from '../src/usage.ts';
import { decide, extractMarkdown, failureNotes, improverPrompt, proposeCandidate } from '../src/improve.ts';
import { makeProject, tmp, write } from './helpers.ts';

const CLI = join(import.meta.dirname, '..', 'src', 'cli.ts');

test('prune: ablation finds the skill that helps, the no-op, and the dead subagent', async () => {
  const { root, cfg } = makeProject({ repeats: 6 });
  const res = await runSuites({ root, cfg, suites: loadSuites(root, cfg.evalsDir), ablation: true, quiet: true });
  const run = loadRun(root, cfg, res.id);
  assert.ok(run.results.some((r) => r.variant === 'without'));
  const rows = Object.fromEntries(analyze(root, cfg, run, loadSuites(root, cfg.evalsDir), null).map((r) => [r.subject, r]));
  assert.equal(rows['release-notes'].verdict, 'keep');
  assert.equal(rows['release-notes'].withoutRate, 0);
  assert.equal(rows['release-notes'].withRate, 1);
  assert.equal(rows['python-hello'].verdict, 'no-op');
  assert.equal(rows['python-hello'].action, 'PRUNE');
  assert.equal(rows['todo-finder'].verdict, 'no-op', 'its task passes without it too');
  assert.equal(rows['todo-finder'].triggerRecall, 0);
  assert.match(formatPrune(Object.values(rows), null), /python-hello\s+PRUNE\s+no-op/);
});

test('prune: a skill that makes things worse is "harmful"; one with no task cases is "untested"', async () => {
  const { root, cfg, script } = makeProject({ repeats: 6 });
  const sc = JSON.parse(readFileSync(script, 'utf8'));
  // With python-hello present the fake now writes a broken file; without it, a correct one.
  sc.rules = sc.rules.map((r: { needs?: string; files?: Record<string, string> }) => (r.needs === '.claude/skills/python-hello' ? { ...r, files: { 'hello.py': 'print("hi")' } } : r));
  writeFileSync(script, JSON.stringify(sc));
  write(root, { '.claude/skills/extra/SKILL.md': '---\nname: extra\ndescription: An extra skill with no task cases at all here.\n---\n', 'evals/extra.eval.json': JSON.stringify({ subject: { type: 'skill', name: 'extra' }, cases: [{ id: 't', type: 'trigger', prompt: 'hello extra', expect: 'not_used' }] }) });
  const run = loadRun(root, cfg, (await runSuites({ root, cfg, suites: loadSuites(root, cfg.evalsDir), ablation: true, quiet: true })).id);
  const rows = Object.fromEntries(analyze(root, cfg, run, loadSuites(root, cfg.evalsDir), null).map((r) => [r.subject, r]));
  assert.equal(rows['python-hello'].verdict, 'harmful');
  assert.equal(rows.extra.verdict, 'untested');
  assert.equal(rows.extra.action, 'WRITE EVALS');
});

test('archive and restore are reversible, for skills and subagents', () => {
  const { root } = makeProject();
  const skill = discover(root).find((s) => s.name === 'python-hello')!;
  const to = archive(root, skill);
  assert.ok(existsSync(join(to, 'SKILL.md')) && !existsSync(join(root, skill.path!)));
  assert.ok(!discover(root).some((s) => s.name === 'python-hello'), 'an archived skill is no longer loaded');
  restore(root, 'python-hello');
  assert.ok(existsSync(join(root, '.claude/skills/python-hello/SKILL.md')));
  const agent = discover(root).find((s) => s.name === 'todo-finder')!;
  archive(root, agent);
  assert.ok(!existsSync(join(root, '.claude/agents/todo-finder.md')));
  restore(root, 'todo-finder');
  assert.ok(existsSync(join(root, '.claude/agents/todo-finder.md')));
  assert.throws(() => restore(root, 'never-existed'), /nothing named/);
});

test('usage: counts real Skill, Agent and /slash uses in this project only, within the window', () => {
  const root = '/work/shop';
  const now = new Date().toISOString();
  const old = new Date(Date.now() - 90 * 86400000).toISOString();
  const ev = (o: object) => JSON.stringify(o);
  const lines = [
    ev({ type: 'assistant', cwd: root, sessionId: 's1', timestamp: now, message: { content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'release-notes' } }] } }),
    ev({ type: 'assistant', cwd: `${root}/sub`, sessionId: 's2', timestamp: now, message: { content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'plugin:release-notes' } }] } }),
    ev({ type: 'assistant', cwd: root, sessionId: 's1', timestamp: now, message: { content: [{ type: 'tool_use', name: 'Agent', input: { subagent_type: 'todo-finder' } }] } }),
    ev({ type: 'user', cwd: root, sessionId: 's3', timestamp: now, message: { content: '<command-name>/release-notes</command-name>' } }),
    ev({ type: 'assistant', cwd: '/work/shop-other', sessionId: 's4', timestamp: now, message: { content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'release-notes' } }] } }),
    ev({ type: 'assistant', cwd: root, sessionId: 's5', timestamp: old, message: { content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'release-notes' } }] } }),
    'garbage',
  ];
  const acc = new Map();
  assert.equal(countUsage(lines, root, Date.now() - 30 * 86400000, acc), true);
  const notes = acc.get('skill:release-notes');
  assert.equal(notes.uses, 3, 'two tool calls and one /slash use; the other project and the old use are left out');
  assert.equal(notes.sessions, 3);
  assert.equal(acc.get('subagent:todo-finder').uses, 1);

  const dir = tmp();
  write(dir, { 'proj-a/s1.jsonl': lines.join('\n') });
  const report = scanUsage(root, 30, dir);
  assert.equal(report.sessionsScanned, 1);
  assert.equal(report.stats[0].name, 'release-notes');
});

test('improve: failures from train cases only; holdout guards against overfitting', async () => {
  const { root, cfg } = makeProject({ repeats: 2 });
  const suite = loadSuites(root, cfg.evalsDir).find((s) => s.subject.name === 'release-notes')!;
  const notes = failureNotes([
    { suite: suite.file, subject: 'release-notes', subjectType: 'skill', caseId: 'trigger', caseType: 'trigger', trial: 1, variant: 'with', pass: false, checks: [], output: { ok: true, text: '', skillsUsed: [], agentsUsed: [], turns: 1, costUsd: 0, durationSec: 1 } },
    { suite: suite.file, subject: 'release-notes', subjectType: 'skill', caseId: 'format-holdout', caseType: 'task', trial: 1, variant: 'with', pass: false, checks: [{ check: { type: 'contains' }, pass: false, detail: 'secret detail' }], output: { ok: true, text: 'x', skillsUsed: [], agentsUsed: [], turns: 1, costUsd: 0, durationSec: 1 } },
  ], suite);
  assert.match(notes, /SHOULD have used the skill/);
  assert.ok(!notes.includes('secret detail'), 'holdout failures are never shown to the improver');
  assert.match(improverPrompt('FILE', 'skill', notes), /Do not quote or special-case the eval prompts/);
  assert.equal(extractMarkdown('Here:\n```markdown\n---\nname: x\n---\nbody\n```'), '---\nname: x\n---\nbody\n');
  assert.equal(extractMarkdown('no file here'), null);
});

test('improve: a candidate that fixes triggering is accepted; one that renames the skill is rejected', async () => {
  const { root, cfg, script } = makeProject({ repeats: 6 });
  // The fake picks up release-notes only when its SKILL.md mentions "changelog entries".
  const sc = JSON.parse(readFileSync(script, 'utf8'));
  sc.rules = sc.rules.map((r: { needs?: string }) => (r.needs === '.claude/skills/release-notes' ? { ...r, needs: '.claude/skills/release-notes/SKILL.md#changelog entries' } : r));
  sc.rules.unshift({ match: 'You maintain a Claude Code', text: 'Here you go:\n```markdown\n---\nname: release-notes\ndescription: Use when asked for release notes or changelog entries.\n---\nSame body.\n```' });
  writeFileSync(script, JSON.stringify(sc));
  const suite = loadSuites(root, cfg.evalsDir).find((s) => s.subject.name === 'release-notes')!;
  const subject = discover(root).find((s) => s.name === 'release-notes')!;
  const before = loadRun(root, cfg, (await runSuites({ root, cfg, suites: [suite], quiet: true })).id);
  const cand = await proposeCandidate(root, cfg, subject, failureNotes(before.results, suite), join(root, '.evalkeeper/candidates/x'));
  assert.match(readFileSync(cand.file, 'utf8'), /changelog entries/);
  assert.match(readFileSync(join(root, '.claude/skills/release-notes/SKILL.md'), 'utf8'), /team's changelog style/, 'the project is untouched');
  const after = loadRun(root, cfg, (await runSuites({ root, cfg, suites: [suite], overlay: { subject, from: cand.dir }, quiet: true })).id);
  const d = decide(before, after, suite, cfg.alpha);
  assert.equal(d.decision, 'accept', d.reason);
  assert.ok(d.holdout && d.holdout.after.rate >= d.holdout.before.rate);
  assert.equal(decide(after, before, suite, cfg.alpha).decision, 'reject');

  sc.rules[0].text = '```markdown\n---\nname: renamed\ndescription: x\n---\n```';
  writeFileSync(script, JSON.stringify(sc));
  await assert.rejects(proposeCandidate(root, cfg, subject, '', join(root, '.evalkeeper/candidates/y')), /renamed/);
});

test('cli: prune, usage, restore and improve --apply end to end', () => {
  const { root, script } = makeProject({ repeats: 4 });
  write(root, { 'evalkeeper.config.json': JSON.stringify({ agent: 'fake', agents: { fake: { adapter: 'fake' } }, judge: { agent: 'fake' }, improver: { agent: 'fake' }, repeats: 4 }) });
  const sc = JSON.parse(readFileSync(script, 'utf8'));
  sc.rules = sc.rules.map((r: { needs?: string }) => (r.needs === '.claude/skills/release-notes' ? { ...r, needs: '.claude/skills/release-notes/SKILL.md#changelog entries' } : r));
  sc.rules.unshift({ match: 'You maintain a Claude Code', text: '```markdown\n---\nname: release-notes\ndescription: Use when asked for release notes or changelog entries.\n---\nBody.\n```' });
  writeFileSync(script, JSON.stringify(sc));
  const env = { ...process.env, EVALKEEPER_FAKE_SCRIPT: script, EVALKEEPER_TRANSCRIPTS: tmp() };
  const cli = (...args: string[]) => spawnSync(process.execPath, [CLI, '--root', root, ...args], { encoding: 'utf8', env });

  const prune = cli('prune', '--apply');
  assert.equal(prune.status, 0, prune.stderr);
  assert.match(prune.stdout, /python-hello\s+PRUNE\s+no-op/);
  assert.match(prune.stdout, /archived python-hello/);
  assert.match(prune.stdout, /release-notes\s+FIX\s+failing/, 'a broken skill is fixed, not pruned');
  assert.ok(!/archived release-notes/.test(prune.stdout));
  assert.ok(!existsSync(join(root, '.claude/skills/python-hello')));
  assert.equal(cli('restore', 'python-hello').status, 0);
  assert.ok(existsSync(join(root, '.claude/skills/python-hello/SKILL.md')));
  assert.match(cli('usage').stdout, /python-hello\s+skill\s+0\s+0\s+never/);

  const imp = cli('improve', 'release-notes', '--apply');
  assert.equal(imp.status, 0, imp.stderr);
  assert.match(imp.stdout, /round 1: ACCEPT/);
  assert.match(readFileSync(join(root, '.claude/skills/release-notes/SKILL.md'), 'utf8'), /changelog entries/);
});
