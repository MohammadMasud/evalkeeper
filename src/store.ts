// Where results live.
//   <dataDir>/runs/<id>/meta.json, results.jsonl, logs/   local, detailed, not committed
//   <evalsDir>/history.jsonl                              one summary line per recorded run: commit it to track over time
//   <evalsDir>/baseline.json                              the reference a gate compares against: commit it
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from './config.ts';
import type { RunMeta, RunSummary, SubjectScore, TrialResult } from './types.ts';
import { mean, wilson } from './stats.ts';

export function runsDir(root: string, cfg: Config): string {
  return join(root, cfg.dataDir, 'runs');
}

export function runDir(root: string, cfg: Config, id: string): string {
  return join(runsDir(root, cfg), id);
}

export function newRunId(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${Math.random().toString(36).slice(2, 6)}`;
}

export function saveMeta(root: string, cfg: Config, meta: RunMeta): void {
  const dir = runDir(root, cfg, meta.id);
  mkdirSync(join(dir, 'logs'), { recursive: true });
  writeFileSync(join(dir, 'meta.json'), JSON.stringify(meta, null, 2) + '\n');
}

export function appendResult(root: string, cfg: Config, id: string, r: TrialResult): void {
  appendFileSync(join(runDir(root, cfg, id), 'results.jsonl'), JSON.stringify(r) + '\n');
}

export interface LoadedRun {
  meta: RunMeta;
  results: TrialResult[];
}

export function listRuns(root: string, cfg: Config): string[] {
  const dir = runsDir(root, cfg);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((d) => existsSync(join(dir, d, 'meta.json'))).sort();
}

export function resolveRun(root: string, cfg: Config, ref: string | undefined, opts: { ablation?: boolean; offset?: number } = {}): string {
  let runs = listRuns(root, cfg);
  if (opts.ablation !== undefined) runs = runs.filter((id) => loadRun(root, cfg, id).meta.ablation === opts.ablation);
  if (!ref || ref === 'latest') {
    const id = runs[runs.length - 1 - (opts.offset ?? 0)];
    if (!id) throw new Error(opts.offset ? 'need at least two runs to compare' : 'no runs yet: run `evalkeeper run` first');
    return id;
  }
  const match = runs.filter((id) => id === ref || id.startsWith(ref) || id.endsWith(ref));
  if (match.length !== 1) throw new Error(match.length ? `"${ref}" matches several runs: ${match.join(', ')}` : `no run "${ref}"`);
  return match[0];
}

export function loadRun(root: string, cfg: Config, id: string): LoadedRun {
  const dir = runDir(root, cfg, id);
  const meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8')) as RunMeta;
  const file = join(dir, 'results.jsonl');
  const results = existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as TrialResult) : [];
  return { meta, results };
}

export function scoreSubjects(results: TrialResult[]): SubjectScore[] {
  const by = new Map<string, TrialResult[]>();
  for (const r of results) {
    if (r.variant !== 'with') continue;
    const list = by.get(r.subject) ?? [];
    list.push(r);
    by.set(r.subject, list);
  }
  return [...by.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([subject, rs]) => {
    const passes = rs.filter((r) => r.pass).length;
    const ci = wilson(passes, rs.length);
    const part = (t: 'trigger' | 'task') => ({ trials: rs.filter((r) => r.caseType === t).length, passes: rs.filter((r) => r.caseType === t && r.pass).length });
    return {
      subject, type: rs[0].subjectType, trials: rs.length, passes, rate: passes / rs.length, low: ci.low, high: ci.high,
      trigger: part('trigger'), task: part('task'),
      costUsd: rs.reduce((a, r) => a + r.output.costUsd, 0),
      avgTurns: mean(rs.map((r) => r.output.turns)),
      avgDurationSec: mean(rs.map((r) => r.output.durationSec)),
    };
  });
}

export function summarize(run: LoadedRun): RunSummary {
  const subjects = scoreSubjects(run.results);
  const main = run.results.filter((r) => r.variant === 'with');
  const passes = main.filter((r) => r.pass).length;
  const ci = wilson(passes, main.length);
  return {
    id: run.meta.id, startedAt: run.meta.startedAt, model: run.meta.model, agent: run.meta.agent, gitSha: run.meta.gitSha, label: run.meta.label,
    overall: { trials: main.length, passes, rate: main.length ? passes / main.length : 0, low: ci.low, high: ci.high, costUsd: run.results.reduce((a, r) => a + r.output.costUsd, 0) },
    subjects,
    hashes: run.meta.subjects,
  };
}

export function historyFile(root: string, cfg: Config): string {
  return join(root, cfg.evalsDir, 'history.jsonl');
}

export function recordHistory(root: string, cfg: Config, s: RunSummary): void {
  mkdirSync(join(root, cfg.evalsDir), { recursive: true });
  appendFileSync(historyFile(root, cfg), JSON.stringify(s) + '\n');
}

export function loadHistory(root: string, cfg: Config): RunSummary[] {
  const f = historyFile(root, cfg);
  return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as RunSummary) : [];
}

export interface Baseline {
  run: string;
  savedAt: string;
  meta: RunMeta;
  /** "suite::case" -> passes / trials, for per-case comparison */
  cases: Record<string, { passes: number; trials: number }>;
  summary: RunSummary;
}

export function baselineFile(root: string, cfg: Config): string {
  return join(root, cfg.evalsDir, 'baseline.json');
}

export function caseKey(r: Pick<TrialResult, 'suite' | 'caseId'>): string {
  return `${r.suite}::${r.caseId}`;
}

export function caseTotals(results: TrialResult[]): Record<string, { passes: number; trials: number; subject: string }> {
  const out: Record<string, { passes: number; trials: number; subject: string }> = {};
  for (const r of results) {
    if (r.variant !== 'with') continue;
    const k = caseKey(r);
    out[k] ??= { passes: 0, trials: 0, subject: r.subject };
    out[k].trials++;
    if (r.pass) out[k].passes++;
  }
  return out;
}

export function saveBaseline(root: string, cfg: Config, run: LoadedRun): Baseline {
  const b: Baseline = { run: run.meta.id, savedAt: new Date().toISOString(), meta: run.meta, cases: caseTotals(run.results), summary: summarize(run) };
  mkdirSync(join(root, cfg.evalsDir), { recursive: true });
  writeFileSync(baselineFile(root, cfg), JSON.stringify(b, null, 2) + '\n');
  return b;
}

export function loadBaseline(root: string, cfg: Config): Baseline | null {
  const f = baselineFile(root, cfg);
  return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as Baseline) : null;
}
