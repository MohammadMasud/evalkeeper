// Run suites: every case, `repeats` times, each trial in a fresh workspace.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from './config.ts';
import { makeAgent, emptyOutput, type AgentAdapter } from './agents/index.ts';
import { grade } from './checks.ts';
import { discover } from './discover.ts';
import { appendResult, newRunId, runDir, saveMeta } from './store.ts';
import type { EvalCase, RunMeta, Subject, Suite, TrialResult } from './types.ts';
import { gitSha, pool, sha256, usd, VERSION } from './util.ts';
import { createWorkspace, removeWorkspace } from './workspace.ts';

export interface RunOptions {
  root: string;
  cfg: Config;
  suites: Suite[];
  /** Agent to run (a key of cfg.agents). Default: the suite's own agent for "agent" subjects, else cfg.agent. */
  agent?: string;
  model?: string;
  repeats?: number;
  /** Also run every task case without its subject, to measure what the subject adds. */
  ablation?: boolean;
  /** Test a candidate definition of one subject instead of the current one. */
  overlay?: { subject: Subject; from: string };
  maxCostUsd?: number;
  label?: string;
  keepWorkspaces?: boolean;
  quiet?: boolean;
  log?: (line: string) => void;
}

interface Job {
  suite: Suite;
  evalCase: EvalCase;
  trial: number;
  variant: 'with' | 'without';
}

export function planJobs(suites: Suite[], repeats: number, ablation: boolean): Job[] {
  const jobs: Job[] = [];
  for (const suite of suites) {
    for (const evalCase of suite.cases) {
      for (let t = 1; t <= repeats; t++) {
        jobs.push({ suite, evalCase, trial: t, variant: 'with' });
        // Trigger cases can't run without the subject (it can't be used if it isn't there), and a whole agent can't be removed.
        if (ablation && evalCase.type === 'task' && suite.subject.type !== 'agent') jobs.push({ suite, evalCase, trial: t, variant: 'without' });
      }
    }
  }
  return jobs;
}

export async function runSuites(opts: RunOptions): Promise<{ id: string; results: TrialResult[]; partial: boolean; meta: RunMeta }> {
  const { root, cfg, suites } = opts;
  const log = opts.log ?? ((l: string) => { if (!opts.quiet) console.log(l); });
  const repeats = opts.repeats ?? cfg.repeats;
  const subjects = new Map(discover(root).map((s) => [s.name, s]));
  for (const s of suites) {
    if (s.subject.type !== 'agent' && !subjects.has(s.subject.name)) throw new Error(`${s.file}: no ${s.subject.type} named "${s.subject.name}" in .claude/`);
  }

  const agentFor = (suite: Suite) => opts.agent ?? (suite.subject.type === 'agent' && cfg.agents[suite.subject.name] ? suite.subject.name : cfg.agent);
  const adapters = new Map<string, AgentAdapter>();
  const adapter = (name: string): AgentAdapter => {
    if (!adapters.has(name)) {
      const a = cfg.agents[name];
      if (!a) throw new Error(`no agent "${name}" in the config`);
      adapters.set(name, makeAgent(name, opts.model ? { ...a, model: opts.model } : a));
    }
    return adapters.get(name)!;
  };
  const main = adapter(opts.agent ?? cfg.agent);
  const judgeCfg = cfg.agents[cfg.judge.agent];
  const judge = makeAgent(cfg.judge.agent, judgeCfg);

  const id = newRunId();
  const subjectHashes: Record<string, string> = {};
  for (const s of suites) {
    if (s.subject.type === 'agent') subjectHashes[s.subject.name] = sha256(JSON.stringify(cfg.agents[agentFor(s)] ?? {})).slice(0, 12);
    else subjectHashes[s.subject.name] = opts.overlay?.subject.name === s.subject.name ? `candidate:${opts.overlay.from}` : subjects.get(s.subject.name)!.hash!;
  }
  const meta: RunMeta = {
    id, startedAt: new Date().toISOString(), agent: opts.agent ?? cfg.agent, adapter: main.adapter, model: opts.model ?? main.model, repeats,
    gitSha: gitSha(root), evalkeeperVersion: VERSION, agentVersion: await main.version(),
    subjects: subjectHashes, suites: Object.fromEntries(suites.map((s) => [s.file, s.hash])), ablation: !!opts.ablation, label: opts.label,
  };
  saveMeta(root, cfg, meta);

  const jobs = planJobs(suites, repeats, !!opts.ablation);
  log(`run ${id}: ${jobs.length} trials (${suites.length} suite(s), ${repeats} repeat(s)${opts.ablation ? ', with ablation' : ''}) on ${meta.agent} / ${meta.model}`);
  let spent = 0;
  let done = 0;
  let stopped = false;
  const results: TrialResult[] = [];

  await pool(jobs, cfg.concurrency, async (job) => {
    if (stopped) return;
    if (opts.maxCostUsd !== undefined && spent >= opts.maxCostUsd) {
      if (!stopped) log(`stopping: spent ${usd(spent)}, the limit is ${usd(opts.maxCostUsd)}`);
      stopped = true;
      return;
    }
    const { suite, evalCase, trial, variant } = job;
    const subject = subjects.get(suite.subject.name) ?? { type: 'agent' as const, name: suite.subject.name };
    const ws = createWorkspace({ root, evalCase, without: variant === 'without' ? subject : undefined, overlay: opts.overlay });
    let out;
    try {
      out = await adapter(agentFor(suite)).run(evalCase.prompt, ws);
    } catch (e) {
      out = emptyOutput(String((e as Error).message ?? e));
    }
    const graded = await grade({ suite, evalCase, out, workspace: ws, judge, judgeModel: cfg.judge.model });
    const { log: agentLog, ...output } = out;
    const result: TrialResult = { suite: suite.file, subject: suite.subject.name, subjectType: suite.subject.type, caseId: evalCase.id, caseType: evalCase.type, trial, variant, pass: graded.pass, checks: graded.checks, output };
    appendResult(root, cfg, id, result);
    if (agentLog) writeFileSync(join(runDir(root, cfg, id), 'logs', `${suite.subject.name}--${evalCase.id}--${variant}--${trial}.log`), agentLog);
    results.push(result);
    spent += out.costUsd;
    done++;
    const failed = graded.checks.filter((c) => !c.pass).map((c) => c.detail).join('; ');
    log(`  [${done}/${jobs.length}] ${graded.pass ? 'PASS' : 'FAIL'} ${suite.subject.name} › ${evalCase.id} #${trial}${variant === 'without' ? ' (without)' : ''}${failed ? ` — ${failed.slice(0, 160)}` : ''}`);
    if (opts.keepWorkspaces) log(`      workspace: ${ws}`);
    else removeWorkspace(ws);
  });

  meta.finishedAt = new Date().toISOString();
  meta.partial = stopped || results.length < jobs.length;
  saveMeta(root, cfg, meta);
  return { id, results, partial: meta.partial, meta };
}
