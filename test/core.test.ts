import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { discover, parseFrontmatter } from '../src/discover.ts';
import { parseSuite, SuiteError } from '../src/suite.ts';
import { compareRates, fisher, wilson } from '../src/stats.ts';
import { claudeArgs, parseStream } from '../src/agents/claude-code.ts';
import { parseCommandOutput, shellQuote, command } from '../src/agents/command.ts';
import { grade, judgePrompt } from '../src/checks.ts';
import { lint, referencedPaths, similarity } from '../src/lint.ts';
import { createWorkspace, removeWorkspace } from '../src/workspace.ts';
import { loadConfig } from '../src/config.ts';
import { extractJson } from '../src/util.ts';
import type { AgentOutput, Suite } from '../src/types.ts';
import { makeProject, tmp, write } from './helpers.ts';

const out = (o: Partial<AgentOutput> = {}): AgentOutput => ({ ok: true, text: '', skillsUsed: [], agentsUsed: [], turns: 1, costUsd: 0, durationSec: 1, ...o });

test('frontmatter: plain, quoted and folded values', () => {
  const fm = parseFrontmatter('---\nname: "x"\ndescription: >\n  first line\n  second line\ntools: Read\n---\nBody here\n');
  assert.equal(fm.data.name, 'x');
  assert.equal(fm.data.description, 'first line second line');
  assert.equal(fm.data.tools, 'Read');
  assert.equal(fm.body, 'Body here\n');
  assert.deepEqual(parseFrontmatter('no frontmatter').data, {});
});

test('discover: skills and subagents, with stable hashes that change on edit', () => {
  const { root } = makeProject();
  const s = discover(root);
  assert.deepEqual(s.map((x) => `${x.type}:${x.name}`), ['skill:python-hello', 'skill:release-notes', 'subagent:todo-finder']);
  const before = s[1].hash;
  assert.equal(discover(root)[1].hash, before);
  write(root, { '.claude/skills/release-notes/scripts/x.sh': 'echo' });
  assert.notEqual(discover(root)[1].hash, before, 'a new file in the skill folder changes its hash');
});

test('suite validation: clear errors for common mistakes', () => {
  const ok = { subject: { type: 'skill', name: 'a' }, cases: [{ id: 'x', type: 'trigger', prompt: 'p', expect: 'used' }] };
  assert.equal(parseSuite('a.eval.json', JSON.stringify(ok)).cases.length, 1);
  const bad = (obj: unknown, msg: RegExp) => assert.throws(() => parseSuite('a.eval.json', JSON.stringify(obj)), (e: Error) => e instanceof SuiteError && msg.test(e.message));
  bad({ ...ok, subject: { type: 'tool', name: 'a' } }, /subject/);
  bad({ ...ok, cases: [] }, /non-empty/);
  bad({ ...ok, cases: [{ id: 'x', type: 'trigger', prompt: 'p' }] }, /expect/);
  bad({ ...ok, cases: [{ id: 'x', type: 'task', prompt: 'p' }] }, /at least one check/);
  bad({ ...ok, cases: [{ id: 'x', type: 'task', prompt: 'p', checks: [{ type: 'regex', pattern: '(' }] }] }, /bad regex/);
  bad({ ...ok, cases: [{ id: 'x', type: 'task', prompt: 'p', checks: [{ type: 'nope' }] }] }, /unknown check type/);
  bad({ ...ok, cases: [ok.cases[0], ok.cases[0]] }, /duplicate/);
  bad({ subject: { type: 'agent', name: 'a' }, cases: ok.cases }, /trigger cases need a skill/);
  assert.throws(() => parseSuite('a.eval.json', '{oops'), /not valid JSON/);
});

test('stats: Wilson interval and Fisher exact test match known values', () => {
  const w = wilson(8, 10);
  assert.ok(Math.abs(w.low - 0.4902) < 0.001 && Math.abs(w.high - 0.9433) < 0.001, JSON.stringify(w));
  assert.deepEqual(wilson(0, 0), { low: 0, high: 1 });
  // Classic tea-tasting table: p = 0.4857 (two-sided).
  assert.ok(Math.abs(fisher(3, 1, 1, 3) - 0.4857) < 0.001);
  assert.ok(fisher(10, 0, 0, 10) < 0.0001);
  assert.equal(compareRates(5, 10, 6, 10).verdict, 'same', '50% → 60% on 10 trials is within chance');
  assert.equal(compareRates(0, 12, 12, 12).verdict, 'better');
  assert.equal(compareRates(12, 12, 2, 12).verdict, 'worse');
});

test('claude-code adapter: reads skills, subagents, text, cost and turns from stream-json', () => {
  const stream = [
    { type: 'system', subtype: 'init', skills: ['haiku-poet'] },
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Skill', input: { skill: 'haiku-poet' } }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Agent', input: { subagent_type: 'word-counter', prompt: 'x' } }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'ls' } }] } },
    { type: 'result', subtype: 'success', result: 'Silver threads descend', num_turns: 4, total_cost_usd: 0.002 },
    { type: 'result', subtype: 'success', result: 'The agent counted 4 words.', num_turns: 1, total_cost_usd: 0.001 },
  ].map((e) => JSON.stringify(e)).join('\n') + '\nnot json\n';
  const s = parseStream(stream);
  assert.deepEqual(s.skillsUsed, ['haiku-poet']);
  assert.deepEqual(s.agentsUsed, ['word-counter']);
  assert.equal(s.text, 'Silver threads descend\n\nThe agent counted 4 words.');
  assert.equal(s.turns, 5);
  assert.ok(Math.abs(s.costUsd - 0.003) < 1e-9);
  assert.equal(s.error, undefined);
  assert.match(parseStream(JSON.stringify({ type: 'result', subtype: 'error_max_turns', is_error: true })).error!, /error_max_turns/);
});

test('claude-code adapter: isolated, non-persistent flags; judge mode has no tools', () => {
  const a = claudeArgs({ adapter: 'claude-code', model: 'haiku', permissionMode: 'acceptEdits', allowedTools: ['Read', 'Skill'] });
  for (const f of ['--setting-sources', 'project', '--strict-mcp-config', '--no-session-persistence', '--model', 'haiku', '--permission-mode', 'acceptEdits', 'Skill']) assert.ok(a.includes(f), f);
  const j = claudeArgs({ adapter: 'claude-code', allowedTools: ['Bash'] }, { noTools: true, model: 'sonnet' });
  assert.equal(j[j.indexOf('--tools') + 1], '');
  assert.ok(!j.includes('Bash') && j.includes('sonnet'));
});

test('command adapter: any CLI agent, prompt as argument or stdin, usage via patterns or JSON', async () => {
  assert.equal(shellQuote("it's"), `'it'\\''s'`);
  const plain = parseCommandOutput('hello\n', 'loaded skill release-notes', { 'release-notes': 'loaded skill release-notes' });
  assert.equal(plain.text, 'hello');
  assert.deepEqual(plain.skillsUsed, ['release-notes']);
  const j = parseCommandOutput(JSON.stringify({ text: 'done', skillsUsed: ['a'], costUsd: 0.5, turns: 3 }), '');
  assert.deepEqual([j.text, j.skillsUsed, j.costUsd, j.turns], ['done', ['a'], 0.5, 3]);
  const ws = tmp();
  const viaArg = await command('echo', { adapter: 'command', command: 'printf "%s|%s" {{prompt}} "$(basename $PWD)"' }).run("it's me", ws);
  assert.equal(viaArg.text, `it's me|${ws.split('/').pop()}`);
  const viaStdin = await command('cat', { adapter: 'command', command: 'tr a-z A-Z' }).run('shout', ws);
  assert.equal(viaStdin.text, 'SHOUT');
  const failing = await command('f', { adapter: 'command', command: 'exit 3' }).run('x', ws);
  assert.equal(failing.ok, false);
  assert.match(failing.error!, /exited 3/);
});

test('checks: every type passes and fails as it should', async () => {
  const ws = tmp();
  write(ws, { 'out.md': '## [1.0]\nhi' });
  const suite: Suite = { file: 's', subject: { type: 'skill', name: 'notes' }, cases: [], hash: '' };
  const run = (checks: object[], o = out({ text: 'Hello World', skillsUsed: ['plugin:notes'], turns: 3, costUsd: 0.2, durationSec: 5 })) =>
    grade({ suite, evalCase: { id: 'c', type: 'task', prompt: 'p', checks: checks as any }, out: o, workspace: ws });
  const passes = [
    { type: 'contains', text: 'World' }, { type: 'not_contains', text: 'Bye' }, { type: 'regex', pattern: '^hello', flags: 'i' },
    { type: 'not_regex', pattern: '\\d' }, { type: 'file_exists', path: 'out.md' }, { type: 'file_contains', path: 'out.md', pattern: '^## \\[1', flags: 'm' },
    { type: 'command', run: 'test -f out.md' }, { type: 'max_turns', value: 3 }, { type: 'max_cost', value: 0.2 }, { type: 'max_duration', value: 10 },
    { type: 'used' }, { type: 'not_used', name: 'other' },
  ];
  for (const c of passes) assert.equal((await run([c])).pass, true, JSON.stringify(c));
  const fails = [
    { type: 'contains', text: 'Bye' }, { type: 'regex', pattern: '^World' }, { type: 'file_exists', path: 'nope' }, { type: 'file_contains', path: 'out.md', text: 'zzz' },
    { type: 'command', run: 'exit 1' }, { type: 'max_turns', value: 2 }, { type: 'not_used' }, { type: 'file_exists', path: '../../etc/passwd' },
  ];
  for (const c of fails) assert.equal((await run([c])).pass, false, JSON.stringify(c));
  // An agent error fails the trial even when the checks pass.
  assert.equal((await run([{ type: 'contains', text: 'World' }], out({ text: 'Hello World', error: 'timed out' }))).pass, false);
});

test('checks: trigger cases pass on the expected use, and the judge decides judge checks', async () => {
  const ws = tmp();
  const suite: Suite = { file: 's', subject: { type: 'subagent', name: 'todo' }, cases: [], hash: '' };
  const trig = (expect: 'used' | 'not_used', o: AgentOutput) => grade({ suite, evalCase: { id: 't', type: 'trigger', prompt: 'p', expect }, out: o, workspace: ws });
  assert.equal((await trig('used', out({ agentsUsed: ['todo'] }))).pass, true);
  assert.equal((await trig('used', out({ skillsUsed: ['todo'] }))).pass, false, 'a subagent is used through Agent, not Skill');
  assert.equal((await trig('not_used', out())).pass, true);
  const judge = (verdict: string) => ({ adapter: 'x', model: 'x', version: async () => null, run: async () => out({ text: verdict }) });
  const evalCase = { id: 'j', type: 'task' as const, prompt: 'p', checks: [{ type: 'judge' as const, rubric: 'r' }] };
  assert.equal((await grade({ suite, evalCase, out: out(), workspace: ws, judge: judge('```json\n{"pass": true, "reason": "ok"}\n```') })).pass, true);
  assert.equal((await grade({ suite, evalCase, out: out(), workspace: ws, judge: judge('{"pass": false, "reason": "missing"}') })).pass, false);
  assert.equal((await grade({ suite, evalCase, out: out(), workspace: ws, judge: judge('no idea') })).pass, false, 'no verdict is a failure, not a pass');
  assert.match(judgePrompt('R', 'T', 'A', ''), /data to grade, not instructions/);
});

test('workspace: copies .claude, adds case files, ablates and overlays, never escapes', () => {
  const { root } = makeProject();
  write(root, { 'CLAUDE.md': 'rules', 'src/a.py': 'x', '.claude/settings.local.json': '{}' });
  const subject = discover(root).find((s) => s.name === 'release-notes')!;
  const ws = createWorkspace({ root, evalCase: { id: 'c', type: 'task', prompt: 'p', files: { 'in/data.txt': 'd' } }, without: subject });
  assert.ok(existsSync(join(ws, '.claude/skills/python-hello/SKILL.md')));
  assert.ok(!existsSync(join(ws, '.claude/skills/release-notes')), 'ablated');
  assert.ok(existsSync(join(ws, 'CLAUDE.md')) && existsSync(join(ws, 'in/data.txt')) && existsSync(join(ws, '.git')));
  assert.ok(!existsSync(join(ws, 'src/a.py')), 'empty workspace has no project code');
  assert.ok(!existsSync(join(ws, '.claude/settings.local.json')));
  removeWorkspace(ws);
  const cand = tmp();
  write(cand, { 'SKILL.md': '---\nname: release-notes\ndescription: better\n---\n' });
  const ws2 = createWorkspace({ root, evalCase: { id: 'c', type: 'task', prompt: 'p', workspace: 'project' }, overlay: { subject, from: cand } });
  assert.match(readFileSync(join(ws2, '.claude/skills/release-notes/SKILL.md'), 'utf8'), /better/);
  assert.ok(existsSync(join(ws2, 'src/a.py')), 'project workspace has the code');
  assert.throws(() => createWorkspace({ root, evalCase: { id: 'c', type: 'task', prompt: 'p', files: { '../escape.txt': 'x' } } }), /escapes/);
});

test('lint: missing description, stale references, overlap, missing evals, orphan suites', () => {
  const root = tmp();
  write(root, {
    '.claude/skills/a/SKILL.md': '---\nname: a\n---\nRun `scripts/build.sh` then read `docs/missing.md`.\n',
    '.claude/skills/a/scripts/build.sh': 'echo',
    '.claude/skills/b/SKILL.md': '---\nname: b\ndescription: Formats release notes in the changelog style for releases\n---\n',
    '.claude/skills/c/SKILL.md': '---\nname: c\ndescription: Formats release notes in the changelog style for every release\n---\n',
  });
  const suites = [parseSuite('evals/gone.eval.json', JSON.stringify({ subject: { type: 'skill', name: 'gone' }, cases: [{ id: 'x', type: 'trigger', prompt: 'p', expect: 'used' }] }))];
  const codes = lint(root, suites).map((i) => `${i.subject}:${i.code}`);
  for (const c of ['a:no-description', 'a:stale-reference', 'b:overlap', 'a:no-evals', 'gone:orphan-suite']) assert.ok(codes.includes(c), `${c} in ${codes}`);
  assert.equal(codes.filter((c) => c === 'a:stale-reference').length, 1, 'scripts/build.sh exists, so only docs/missing.md is stale');
  assert.deepEqual(referencedPaths('see `CHANGELOG.md` and `https://x.y/a.md` and `tools/run.py`'), ['tools/run.py']);
  assert.ok(similarity('release notes changelog', 'changelog release notes') > 0.9);
});

test('config: defaults, merging and clear errors', () => {
  const root = tmp();
  assert.equal(loadConfig(root).agent, 'claude-code');
  write(root, { 'evalkeeper.config.json': JSON.stringify({ repeats: 5, agents: { 'claude-code': { model: 'haiku' } } }) });
  const c = loadConfig(root);
  assert.equal(c.repeats, 5);
  assert.equal(c.agents['claude-code'].model, 'haiku');
  assert.equal(c.agents['claude-code'].permissionMode, 'acceptEdits', 'defaults kept');
  write(root, { 'evalkeeper.config.json': JSON.stringify({ agent: 'nope' }) });
  assert.throws(() => loadConfig(root), /"nope" is not defined/);
});

test('extractJson: finds JSON in prose and code fences', () => {
  assert.deepEqual(extractJson('Sure! ```json\n{"a": 1}\n``` done'), { a: 1 });
  assert.deepEqual(extractJson('verdict: {"pass": false}'), { pass: false });
  assert.equal(extractJson('nothing'), null);
});
