import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runSuites, planJobs } from '../src/runner.ts';
import { loadSuites } from '../src/suite.ts';
import { loadRun, saveBaseline, loadBaseline, summarize, recordHistory, loadHistory, resolveRun } from '../src/store.ts';
import { compare, formatCompare, gate, sideFromBaseline, sideFromRun, formatRun } from '../src/compare.ts';
import { htmlReport, markdownSummary } from '../src/report.ts';
import { makeProject, write } from './helpers.ts';

const CLI = join(import.meta.dirname, '..', 'src', 'cli.ts');

test('plan: repeats every case; ablation adds a "without" trial for task cases only', () => {
  const { root, cfg } = makeProject();
  const suites = loadSuites(root, cfg.evalsDir);
  assert.equal(planJobs(suites, 2, false).length, 2 * 8);
  const withAbl = planJobs(suites, 2, true);
  assert.equal(withAbl.filter((j) => j.variant === 'without').length, 2 * 4, '4 task cases');
});

test('run: grades every trial, stores results and logs, and summarizes per subject', async () => {
  const { root, cfg } = makeProject({ repeats: 2 });
  const lines: string[] = [];
  const res = await runSuites({ root, cfg, suites: loadSuites(root, cfg.evalsDir), log: (l) => lines.push(l) });
  assert.equal(res.partial, false);
  const run = loadRun(root, cfg, res.id);
  assert.equal(run.results.length, 16);
  assert.equal(run.meta.adapter, 'fake');
  assert.ok(run.meta.subjects['release-notes'] && run.meta.suites['evals/release-notes.eval.json']);
  const s = summarize(run);
  const by = Object.fromEntries(s.subjects.map((x) => [x.subject, x]));
  assert.equal(by['release-notes'].rate, 1);
  assert.equal(by['python-hello'].rate, 1);
  assert.equal(by['todo-finder'].trigger.passes, 0, 'the fake never uses the subagent');
  assert.equal(by['todo-finder'].task.passes, 2);
  assert.ok(Math.abs(by['release-notes'].costUsd - 0.06) < 1e-9, 'trigger + 2 task cases cost 0.01 each, twice');
  assert.ok(lines.some((l) => l.includes('FAIL todo-finder › trigger')));
  assert.ok(readdirSync(join(root, cfg.dataDir, 'runs', res.id, 'logs')).length === 0, 'the fake writes no logs');
  assert.match(formatRun(run), /todo-finder::trigger|todo-finder.eval.json::trigger/);
});

test('run: a cost limit stops the run and marks it partial', async () => {
  const { root, cfg } = makeProject({ repeats: 3 });
  cfg.concurrency = 1;
  const res = await runSuites({ root, cfg, suites: loadSuites(root, cfg.evalsDir).filter((s) => s.subject.name === 'release-notes'), maxCostUsd: 0.025, quiet: true });
  assert.equal(res.partial, true);
  assert.ok(res.results.length < 12 && res.results.length >= 3);
});

test('compare, baseline and gate: a regression in a skill fails the gate; an unchanged run passes', async () => {
  const { root, cfg, script } = makeProject({ repeats: 6 });
  const suites = loadSuites(root, cfg.evalsDir);
  const first = loadRun(root, cfg, (await runSuites({ root, cfg, suites, quiet: true })).id);
  saveBaseline(root, cfg, first);
  const b = loadBaseline(root, cfg)!;
  assert.equal(b.run, first.meta.id);

  const same = loadRun(root, cfg, (await runSuites({ root, cfg, suites, quiet: true })).id);
  const c1 = compare(sideFromBaseline(b), sideFromRun(same), cfg.alpha);
  assert.ok(c1.subjects.every((s) => s.verdict === 'same'));
  assert.equal(gate(c1, same).ok, true);

  // Break the release-notes skill: the fake now writes the wrong format even with the skill present.
  const sc = JSON.parse(readFileSync(script, 'utf8'));
  sc.rules = sc.rules.filter((r: { needs?: string }) => r.needs !== '.claude/skills/release-notes');
  sc.rules.unshift({ match: 'release notes', skillsUsed: ['release-notes'], files: { 'CHANGELOG.md': 'wrong\n' } });
  writeFileSync(script, JSON.stringify(sc));
  write(root, { '.claude/skills/release-notes/SKILL.md': '---\nname: release-notes\ndescription: edited\n---\n' });
  const broken = loadRun(root, cfg, (await runSuites({ root, cfg, suites, quiet: true })).id);
  const c2 = compare(sideFromBaseline(b), sideFromRun(broken), cfg.alpha);
  const notes = c2.subjects.find((s) => s.subject === 'release-notes')!;
  assert.equal(notes.verdict, 'worse');
  assert.equal(notes.changed, true, 'the definition hash changed');
  const g = gate(c2, broken);
  assert.equal(g.ok, false);
  assert.match(g.reasons.join('\n'), /release-notes regressed/);
  assert.match(formatCompare(c2), /▼ evals\/release-notes.eval.json::format/);
  // Run-vs-run comparison and run lookup by prefix.
  assert.equal(resolveRun(root, cfg, undefined), broken.meta.id);
  assert.equal(resolveRun(root, cfg, undefined, { offset: 1 }), same.meta.id);
  assert.equal(compare(sideFromRun(same), sideFromRun(broken)).overall.verdict, 'worse');
  assert.equal(gate(c2, broken, 0.99).reasons.some((r) => r.includes('under the minimum')), true);
});

test('compare: warns when the suite or model changed, and compares only shared cases', async () => {
  const { root, cfg } = makeProject({ repeats: 1 });
  const a = loadRun(root, cfg, (await runSuites({ root, cfg, suites: loadSuites(root, cfg.evalsDir), quiet: true })).id);
  const suitePath = join(root, 'evals/python-hello.eval.json');
  const s = JSON.parse(readFileSync(suitePath, 'utf8'));
  s.cases.push({ id: 'extra', type: 'trigger', prompt: 'hello in Python again', expect: 'used' });
  writeFileSync(suitePath, JSON.stringify(s));
  const b = loadRun(root, cfg, (await runSuites({ root, cfg, suites: loadSuites(root, cfg.evalsDir), model: 'other', quiet: true })).id);
  const c = compare(sideFromRun(a), sideFromRun(b));
  assert.ok(c.warnings.some((w) => w.includes('python-hello.eval.json changed')));
  assert.ok(c.warnings.some((w) => w.includes('different models')));
  assert.ok(c.warnings.some((w) => w.includes('1 case(s) only in')));
});

test('history and reports: recorded runs, Markdown summary and a self-contained HTML page', async () => {
  const { root, cfg } = makeProject({ repeats: 1 });
  for (const label of ['week 1', 'week 2']) {
    const run = loadRun(root, cfg, (await runSuites({ root, cfg, suites: loadSuites(root, cfg.evalsDir), label, quiet: true })).id);
    recordHistory(root, cfg, summarize(run));
  }
  const h = loadHistory(root, cfg);
  assert.equal(h.length, 2);
  assert.deepEqual(h.map((x) => x.label), ['week 1', 'week 2']);
  const html = htmlReport(h);
  assert.match(html, /<!DOCTYPE html>/);
  assert.match(html, /<svg/);
  assert.match(html, /release-notes/);
  assert.ok(!/https?:\/\//.test(html.replace(/xmlns="http:\/\/www.w3.org\/2000\/svg"/g, '')), 'no external resources');
  assert.match(markdownSummary(h[1]), /\| release-notes \| skill \| 100%/);
});

test('cli: init, list, lint, run, show, baseline, gate, history, report end to end', () => {
  const { root, script } = makeProject({ repeats: 1 });
  const cli = (...args: string[]) => spawnSync(process.execPath, [CLI, '--root', root, ...args], { encoding: 'utf8', env: { ...process.env, EVALKEEPER_FAKE_SCRIPT: script, GITHUB_STEP_SUMMARY: '' } });
  write(root, { 'evalkeeper.config.json': JSON.stringify({ agent: 'fake', agents: { fake: { adapter: 'fake' } }, judge: { agent: 'fake' }, improver: { agent: 'fake' }, repeats: 1 }) });
  const init = cli('init');
  assert.equal(init.status, 0, init.stderr);
  assert.match(readFileSync(join(root, '.gitignore'), 'utf8'), /\.evalkeeper\//);
  assert.match(cli('list').stdout, /release-notes\s+skill\s+2\s+2/);
  assert.equal(cli('lint').status, 0);
  const run = cli('run', '--record', '--label', 'first');
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /overall: \d+%/);
  assert.match(run.stdout, /recorded in evals\/history.jsonl/);
  assert.match(cli('show').stdout, /release-notes/);
  assert.equal(cli('baseline').status, 0);
  assert.ok(existsSync(join(root, 'evals/baseline.json')));
  assert.equal(cli('run', '--subject', 'python-hello').status, 0);
  const g = cli('gate');
  assert.equal(g.status, 0, g.stdout + g.stderr);
  assert.match(g.stdout, /gate: passed/);
  assert.match(cli('history').stdout, /first/);
  assert.equal(cli('report').status, 0);
  assert.ok(existsSync(join(root, '.evalkeeper/report.html')));
  const json = JSON.parse(cli('show', '--json').stdout);
  assert.equal(json.subjects[0].subject, 'python-hello');
  const bad = cli('frobnicate');
  assert.equal(bad.status, 2);
  const err = cli('run', '--subject', 'nope');
  assert.equal(err.status, 2);
  assert.match(err.stderr, /no matching suites/);
});
