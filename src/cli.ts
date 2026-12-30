#!/usr/bin/env node
// evalkeeper: evaluate, benchmark, improve and prune the agents and skills in any project.
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { makeAgent } from './agents/index.ts';
import { compare, formatCompare, formatRun, gate, sideFromBaseline, sideFromRun } from './compare.ts';
import { CONFIG_FILE, defaultConfig, loadConfig, type Config } from './config.ts';
import { discover, findSubject } from './discover.ts';
import { applyCandidate, decide, definitionFile, draftPrompt, failureNotes, proposeCandidate } from './improve.ts';
import { lint } from './lint.ts';
import { analyze, archive, formatPrune, restore } from './prune.ts';
import { htmlReport, markdownSummary } from './report.ts';
import { planJobs, runSuites } from './runner.ts';
import { loadBaseline, loadHistory, loadRun, recordHistory, resolveRun, saveBaseline, summarize } from './store.ts';
import { loadSuites, parseSuite } from './suite.ts';
import type { Suite } from './types.ts';
import { extractJson, pct, table, VERSION } from './util.ts';
import { scanUsage } from './usage.ts';

const HELP = `evalkeeper ${VERSION}: evaluate, benchmark, improve and prune agents and skills

Setup
  init                       create ${CONFIG_FILE}, evals/ and a starter suite for each skill and subagent
  list                       skills, subagents and agents, with eval coverage and latest score
  lint                       static checks: descriptions, stale references, overlaps, missing evals (no model)
  draft <name>               have the model draft an eval suite for a skill or subagent

Measure
  run                        run the eval suites   [--subject a,b] [--case id] [--tag t] [--repeats n]
                             [--agent name] [--model m] [--ablation] [--max-cost usd] [--record] [--label text] [--keep]
                             [--dry-run: say how many agent runs it would take, run nothing]
  show [run]                 a run's scores and failures
  compare [before] [after]   two runs, with what is more than chance   [--baseline: latest run vs the baseline]
  baseline [run]             save a run as the committed baseline (evals/baseline.json)
  gate [run]                 exit 1 if a run regressed against the baseline (for CI)
  history                    recorded runs over time (evals/history.jsonl)
  report [--out file]        HTML report with trends

Maintain
  usage [--days n]           how often each skill and subagent was really used in Claude Code sessions here
  prune [--from run]         find no-op, harmful and dead skills (runs an ablation run unless --from)  [--apply] [--dry-run]
  restore <name>             bring back an archived skill or subagent
  improve <name>             propose a better version, test it, keep it only if it wins   [--rounds n] [--apply]
                             [--candidate <file or folder>: test your own version instead of proposing one]

Global: --root <dir> (default: current folder), --config <file>, --json
`;

const opts = {
  root: { type: 'string' }, config: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
  subject: { type: 'string' }, case: { type: 'string' }, tag: { type: 'string' }, repeats: { type: 'string' }, agent: { type: 'string' },
  model: { type: 'string' }, ablation: { type: 'boolean' }, 'max-cost': { type: 'string' }, record: { type: 'boolean' }, label: { type: 'string' },
  keep: { type: 'boolean' }, baseline: { type: 'boolean' }, out: { type: 'string' }, days: { type: 'string' }, from: { type: 'string' },
  apply: { type: 'boolean' }, rounds: { type: 'string' }, force: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, candidate: { type: 'string' },
} as const;

function selectSuites(all: Suite[], v: { subject?: string; case?: string; tag?: string }): Suite[] {
  const names = v.subject ? new Set(v.subject.split(',').map((s) => s.trim())) : null;
  return all
    .filter((s) => !names || names.has(s.subject.name))
    .map((s) => ({ ...s, cases: s.cases.filter((c) => (!v.case || c.id === v.case) && (!v.tag || (c.tags ?? []).includes(v.tag))) }))
    .filter((s) => s.cases.length);
}

function num(v: string | undefined, name: string): number | undefined {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new Error(`--${name} needs a number`);
  return n;
}

function starterSuite(name: string, type: string, description: string): string {
  return JSON.stringify({
    subject: { type, name },
    cases: [
      { id: 'should-use-1', type: 'trigger', prompt: `TODO: a realistic request that should use ${name}. (${description.slice(0, 120)})`, expect: 'used' },
      { id: 'near-miss-1', type: 'trigger', prompt: 'TODO: a request on a similar topic that should NOT use it', expect: 'not_used' },
      { id: 'task-1', type: 'task', prompt: 'TODO: a task where this skill should make the result better', checks: [{ type: 'regex', pattern: 'TODO: what a good answer contains' }] },
    ],
  }, null, 2) + '\n';
}

function dryRun(selected: Suite[], repeats: number, ablation: boolean, agent: string, model?: string): number {
  const jobs = planJobs(selected, repeats, ablation);
  const judged = jobs.filter((j) => (j.evalCase.checks ?? []).some((c) => c.type === 'judge')).length;
  console.log(`would run ${jobs.length} agent run(s): ${selected.length} suite(s), ${selected.reduce((a, s) => a + s.cases.length, 0)} case(s), ${repeats} repeat(s)${ablation ? ', task cases also without their subject' : ''}, on ${agent}${model ? ` / ${model}` : ''}${judged ? `, plus ${judged} judge call(s)` : ''}. Nothing was run.`);
  return 0;
}

async function main(): Promise<number> {
  const { values: v, positionals } = parseArgs({ args: process.argv.slice(2), options: opts, allowPositionals: true });
  const [cmd, ...args] = positionals;
  if (!cmd || v.help || cmd === 'help') { console.log(HELP); return 0; }
  if (cmd === 'version' || cmd === '--version') { console.log(VERSION); return 0; }
  const root = resolve(v.root ?? process.cwd());
  const cfg: Config = loadConfig(root, v.config);
  const out = (data: unknown, text: string) => console.log(v.json ? JSON.stringify(data, null, 2) : text);
  const suites = () => loadSuites(root, cfg.evalsDir);

  switch (cmd) {
    case 'init': {
      const created: string[] = [];
      if (!existsSync(join(root, CONFIG_FILE))) {
        const c = defaultConfig();
        writeFileSync(join(root, CONFIG_FILE), JSON.stringify({ agent: c.agent, agents: c.agents, judge: c.judge, improver: c.improver, repeats: c.repeats, concurrency: c.concurrency }, null, 2) + '\n');
        created.push(CONFIG_FILE);
      }
      mkdirSync(join(root, cfg.evalsDir), { recursive: true });
      const have = new Set(suites().map((s) => s.subject.name));
      for (const s of discover(root)) {
        if (have.has(s.name)) continue;
        const f = join(cfg.evalsDir, `${s.name}.eval.json`);
        writeFileSync(join(root, f), starterSuite(s.name, s.type, s.description ?? ''));
        created.push(f);
      }
      const gi = join(root, '.gitignore');
      if (!existsSync(gi) || !readFileSync(gi, 'utf8').split('\n').includes(`${cfg.dataDir}/`)) {
        appendFileSync(gi, `${existsSync(gi) && !readFileSync(gi, 'utf8').endsWith('\n') ? '\n' : ''}${cfg.dataDir}/\n`);
        created.push('.gitignore entry');
      }
      console.log(created.length ? `created: ${created.join(', ')}` : 'nothing to do: already set up');
      console.log('Next: replace the TODO cases (or `evalkeeper draft <name>`), then `evalkeeper run`.');
      return 0;
    }

    case 'list': {
      const all = suites();
      let latest = null;
      try { latest = summarize(loadRun(root, cfg, resolveRun(root, cfg, undefined))); } catch { /* no runs */ }
      const rows = discover(root).map((s) => {
        const cases = all.filter((x) => x.subject.name === s.name).flatMap((x) => x.cases);
        const score = latest?.subjects.find((x) => x.subject === s.name);
        return [s.name, s.type, String(cases.filter((c) => c.type === 'trigger').length), String(cases.filter((c) => c.type === 'task').length), score ? pct(score.rate) : '—', (s.description ?? '').slice(0, 60)];
      });
      for (const s of all.filter((x) => x.subject.type === 'agent')) rows.push([s.subject.name, 'agent', '—', String(s.cases.length), latest?.subjects.find((x) => x.subject === s.subject.name) ? pct(latest.subjects.find((x) => x.subject === s.subject.name)!.rate) : '—', '']);
      out(rows, rows.length ? table(['name', 'type', 'trigger cases', 'task cases', 'latest', 'description'], rows) : 'No skills (.claude/skills/*/SKILL.md), subagents (.claude/agents/*.md) or agent suites found.');
      return 0;
    }

    case 'lint': {
      const issues = lint(root, suites());
      out(issues, issues.length ? issues.map((i) => `${i.level === 'error' ? '✖' : '⚠'} ${i.subject}: ${i.message}`).join('\n') : '✔ no issues');
      return issues.some((i) => i.level === 'error') ? 1 : 0;
    }

    case 'draft': {
      const name = args[0];
      if (!name) throw new Error('usage: evalkeeper draft <name>');
      const s = findSubject(root, name);
      if (!s) throw new Error(`no skill or subagent named "${name}"`);
      const file = join(root, cfg.evalsDir, `${name}.eval.json`);
      if (existsSync(file) && !v.force) throw new Error(`${cfg.evalsDir}/${name}.eval.json exists (use --force to replace it)`);
      const agent = makeAgent(cfg.improver.agent, cfg.agents[cfg.improver.agent]);
      console.log(`asking ${cfg.improver.agent} to draft cases for ${name}…`);
      const res = await agent.run(draftPrompt(readFileSync(definitionFile(root, s), 'utf8'), s.type, name), root, { noTools: true, model: cfg.improver.model, timeoutSec: 600 });
      const json = extractJson(res.text);
      if (!json) throw new Error(`no JSON in the answer${res.error ? `: ${res.error}` : ''}`);
      const text = JSON.stringify(json, null, 2) + '\n';
      const suite = parseSuite(file, text, root);
      mkdirSync(join(root, cfg.evalsDir), { recursive: true });
      writeFileSync(file, text);
      console.log(`wrote ${suite.file}: ${suite.cases.length} cases. Read them before relying on them: a drafted case can test the wrong thing.`);
      return 0;
    }

    case 'run': {
      const selected = selectSuites(suites(), v);
      if (!selected.length) throw new Error(`no matching suites in ${cfg.evalsDir}/ (files named *.eval.json)`);
      if (v['dry-run']) return dryRun(selected, num(v.repeats, 'repeats') ?? cfg.repeats, !!v.ablation, v.agent ?? cfg.agent, v.model ?? cfg.agents[v.agent ?? cfg.agent]?.model);
      const res = await runSuites({ root, cfg, suites: selected, agent: v.agent, model: v.model, repeats: num(v.repeats, 'repeats'), ablation: v.ablation, maxCostUsd: num(v['max-cost'], 'max-cost'), label: v.label, keepWorkspaces: v.keep, quiet: v.json });
      const run = loadRun(root, cfg, res.id);
      if (v.record) {
        if (res.partial) console.log('not recorded: the run is partial');
        else { recordHistory(root, cfg, summarize(run)); }
      }
      out(summarize(run), `\n${formatRun(run)}${v.record && !res.partial ? `\n\nrecorded in ${cfg.evalsDir}/history.jsonl` : ''}`);
      return 0;
    }

    case 'show': {
      const run = loadRun(root, cfg, resolveRun(root, cfg, args[0]));
      out(summarize(run), formatRun(run));
      return 0;
    }

    case 'compare': {
      let c;
      if (v.baseline) {
        const b = loadBaseline(root, cfg);
        if (!b) throw new Error('no baseline yet: `evalkeeper baseline` saves one');
        c = compare(sideFromBaseline(b), sideFromRun(loadRun(root, cfg, resolveRun(root, cfg, args[0]))), cfg.alpha);
      } else {
        const before = args[1] ? resolveRun(root, cfg, args[0]) : resolveRun(root, cfg, undefined, { offset: 1 });
        const after = args[1] ? resolveRun(root, cfg, args[1]) : resolveRun(root, cfg, args[0]);
        c = compare(sideFromRun(loadRun(root, cfg, before)), sideFromRun(loadRun(root, cfg, after)), cfg.alpha);
      }
      out(c, formatCompare(c));
      return 0;
    }

    case 'baseline': {
      const run = loadRun(root, cfg, resolveRun(root, cfg, args[0]));
      if (run.meta.partial && !v.force) throw new Error('that run is partial; a baseline needs a complete run (--force to save it anyway)');
      const b = saveBaseline(root, cfg, run);
      console.log(`baseline saved: ${cfg.evalsDir}/baseline.json from run ${b.run} (${pct(b.summary.overall.rate)} passed). Commit it.`);
      return 0;
    }

    case 'gate': {
      const b = loadBaseline(root, cfg);
      if (!b) throw new Error('no baseline yet: `evalkeeper baseline` saves one');
      const run = loadRun(root, cfg, resolveRun(root, cfg, args[0]));
      const c = compare(sideFromBaseline(b), sideFromRun(run), cfg.alpha);
      const g = gate(c, run, cfg.gate.minRate);
      const md = `${markdownSummary(summarize(run))}\n\n**Gate: ${g.ok ? '✅ passed' : '❌ failed'}**${g.reasons.map((r) => `\n- ${r}`).join('')}\n\n<details><summary>Compared with the baseline</summary>\n\n\`\`\`\n${formatCompare(c)}\n\`\`\`\n</details>\n`;
      if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
      out({ ...g, compare: c }, `${formatCompare(c)}\n\ngate: ${g.ok ? 'passed' : 'FAILED'}${g.reasons.map((r) => `\n  - ${r}`).join('')}`);
      return g.ok ? 0 : 1;
    }

    case 'history': {
      const h = loadHistory(root, cfg);
      if (!h.length) { out([], `no recorded runs: \`evalkeeper run --record\` adds one to ${cfg.evalsDir}/history.jsonl`); return 0; }
      const subjects = [...new Set(h.flatMap((x) => x.subjects.map((s) => s.subject)))].sort();
      const rows = h.map((x) => [x.startedAt.slice(0, 16).replace('T', ' '), x.label ?? '', x.model, pct(x.overall.rate), ...subjects.map((s) => { const sc = x.subjects.find((y) => y.subject === s); return sc ? pct(sc.rate) : '—'; })]);
      out(h, table(['run (UTC)', 'label', 'model', 'overall', ...subjects], rows));
      return 0;
    }

    case 'report': {
      const h = loadHistory(root, cfg);
      const file = resolve(root, v.out ?? join(cfg.dataDir, 'report.html'));
      mkdirSync(join(file, '..'), { recursive: true });
      writeFileSync(file, htmlReport(h));
      console.log(`wrote ${file}`);
      return 0;
    }

    case 'usage': {
      const days = num(v.days, 'days') ?? cfg.prune.usageDays;
      const u = scanUsage(root, days);
      const mine = discover(root);
      const rows = mine.map((s) => {
        const st = u.stats.find((x) => x.name === s.name);
        return [s.name, s.type, String(st?.uses ?? 0), String(st?.sessions ?? 0), st?.lastUsed?.slice(0, 10) ?? 'never'];
      });
      const others = u.stats.filter((x) => !mine.some((s) => s.name === x.name)).map((x) => [x.name, `${x.kind} (not in this project)`, String(x.uses), String(x.sessions), x.lastUsed?.slice(0, 10) ?? '']);
      out(u, `${table(['name', 'type', 'uses', 'sessions', 'last used'], [...rows, ...others])}\n\nlast ${days} days, ${u.sessionsScanned} Claude Code session(s) in ${root}. evalkeeper's own runs are not saved as sessions, so they don't count.`);
      return 0;
    }

    case 'prune': {
      const all = suites();
      let runId = v.from ? resolveRun(root, cfg, v.from) : undefined;
      if (!runId && v['dry-run']) return dryRun(all.filter((s) => s.subject.type !== 'agent'), num(v.repeats, 'repeats') ?? cfg.repeats, true, cfg.agent, cfg.agents[cfg.agent]?.model);
      if (!runId) {
        console.log('measuring each skill and subagent with and without it (ablation run)…');
        const res = await runSuites({ root, cfg, suites: all.filter((s) => s.subject.type !== 'agent'), repeats: num(v.repeats, 'repeats'), ablation: true, maxCostUsd: num(v['max-cost'], 'max-cost'), label: 'prune', quiet: v.json });
        runId = res.id;
      }
      const run = loadRun(root, cfg, runId);
      if (!run.meta.ablation) throw new Error(`run ${runId} has no ablation; prune needs \`evalkeeper run --ablation\` or no --from`);
      const usage = scanUsage(root, num(v.days, 'days') ?? cfg.prune.usageDays);
      const rows = analyze(root, cfg, run, all, usage);
      out(rows, `\n${formatPrune(rows, usage)}`);
      if (v.apply) {
        for (const r of rows.filter((x) => x.action === 'PRUNE')) {
          const s = findSubject(root, r.subject)!;
          console.log(`archived ${r.subject} → ${archive(root, s)}`);
        }
      }
      return 0;
    }

    case 'restore': {
      if (!args[0]) throw new Error('usage: evalkeeper restore <name>');
      console.log(`restored ${restore(root, args[0])}`);
      return 0;
    }

    case 'improve': {
      const name = args[0];
      if (!name) throw new Error('usage: evalkeeper improve <name>');
      const subject = findSubject(root, name);
      if (!subject) throw new Error(`no skill or subagent named "${name}"`);
      const suite = suites().find((s) => s.subject.name === name);
      if (!suite) throw new Error(`no eval suite for ${name}: \`evalkeeper draft ${name}\``);
      const repeats = num(v.repeats, 'repeats');
      const rounds = num(v.rounds, 'rounds') ?? 1;
      let current = v.from ? loadRun(root, cfg, resolveRun(root, cfg, v.from)) : null;
      if (!current) {
        console.log(`measuring the current ${name}…`);
        current = loadRun(root, cfg, (await runSuites({ root, cfg, suites: [suite], repeats, label: `improve:${name}:current`, quiet: v.json })).id);
      }
      let best = { run: current, dir: null as string | null };
      if (v.candidate) {
        const from = resolve(v.candidate);
        if (!existsSync(from)) throw new Error(`no candidate at ${v.candidate}`);
        // A skill candidate may be the SKILL.md alone: test it inside a copy of the skill folder.
        let dir = from;
        if (subject.type === 'skill' && !statSync(from).isDirectory()) {
          dir = join(root, cfg.dataDir, 'candidates', name, `${Date.now()}`, subject.path!.split('/').pop()!);
          mkdirSync(dir, { recursive: true });
          cpSync(join(root, subject.path!), dir, { recursive: true });
          cpSync(from, join(dir, 'SKILL.md'));
        }
        console.log(`testing candidate ${v.candidate}…`);
        const tried = loadRun(root, cfg, (await runSuites({ root, cfg, suites: [suite], repeats, overlay: { subject, from: dir }, label: `improve:${name}:candidate`, quiet: v.json })).id);
        const d = decide(current, tried, suite, cfg.alpha);
        console.log(`candidate: ${d.decision.toUpperCase()}: ${pct(d.all.before.rate)} → ${pct(d.all.after.rate)} (p=${d.all.p.toFixed(3)})${d.holdout ? `, holdout ${pct(d.holdout.before.rate)} → ${pct(d.holdout.after.rate)}` : ''}: ${d.reason}`);
        console.log(`runs: current ${current.meta.id}, candidate ${tried.meta.id}`);
        if (d.decision === 'accept') best = { run: tried, dir };
      }
      for (let round = 1; round <= (v.candidate ? 0 : rounds); round++) {
        const outDir = join(root, cfg.dataDir, 'candidates', name, `${Date.now()}`);
        console.log(`\nround ${round}: proposing a candidate…`);
        const cand = await proposeCandidate(root, cfg, subject, failureNotes(best.run.results, suite), outDir);
        console.log(`candidate: ${cand.file}\ntesting it…`);
        const tried = loadRun(root, cfg, (await runSuites({ root, cfg, suites: [suite], repeats, overlay: { subject, from: cand.dir }, label: `improve:${name}:round${round}`, quiet: v.json })).id);
        const d = decide(best.run, tried, suite, cfg.alpha);
        console.log(`round ${round}: ${d.decision.toUpperCase()}: ${pct(d.all.before.rate)} → ${pct(d.all.after.rate)} (p=${d.all.p.toFixed(3)})${d.holdout ? `, holdout ${pct(d.holdout.before.rate)} → ${pct(d.holdout.after.rate)}` : ''}: ${d.reason}`);
        if (d.decision === 'accept') best = { run: tried, dir: cand.dir };
      }
      if (!best.dir) { console.log(`\nno candidate beat the current ${name} by more than chance; nothing to apply.`); return 0; }
      if (v.apply) { applyCandidate(root, subject, best.dir); console.log(`\napplied to ${subject.path}. Review the diff and commit it, then \`evalkeeper run --record\`.`); }
      else console.log(`\nbest candidate: ${best.dir}\nTo adopt it: cp -R '${best.dir}' '${join(root, subject.path!, '..')}/'  (or rerun with --apply to apply an accepted candidate automatically)`);
      return 0;
    }

    default:
      console.error(`unknown command "${cmd}"\n\n${HELP}`);
      return 2;
  }
}

main().then((code) => process.exit(code), (e) => {
  console.error(`evalkeeper: ${(e as Error).message}`);
  process.exit(2);
});

