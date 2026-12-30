// Compare two runs (or a run with the committed baseline), and gate CI on regressions.
import type { Baseline, LoadedRun } from './store.ts';
import { caseTotals, summarize } from './store.ts';
import { compareRates, type Comparison } from './stats.ts';
import type { RunMeta, TrialResult } from './types.ts';
import { pct, table, usd } from './util.ts';

export interface Side {
  label: string;
  meta: RunMeta;
  results?: TrialResult[];
  cases: Record<string, { passes: number; trials: number; subject?: string }>;
}

export interface SubjectDelta extends Comparison {
  subject: string;
  changed: boolean;
}

export interface CaseFlip {
  key: string;
  before: number;
  after: number;
}

export interface CompareResult {
  before: Side;
  after: Side;
  overall: Comparison;
  subjects: SubjectDelta[];
  flips: CaseFlip[];
  warnings: string[];
}

export function sideFromRun(run: LoadedRun, label?: string): Side {
  return { label: label ?? run.meta.id, meta: run.meta, results: run.results, cases: caseTotals(run.results) };
}

export function sideFromBaseline(b: Baseline): Side {
  return { label: `baseline (${b.run})`, meta: b.meta, cases: b.cases };
}

function subjectOf(key: string, side: Side): string {
  return side.cases[key]?.subject ?? key.split('::')[0];
}

export function compare(before: Side, after: Side, alpha = 0.05): CompareResult {
  const warnings: string[] = [];
  if (before.meta.model !== after.meta.model) warnings.push(`different models: ${before.meta.model} vs ${after.meta.model}`);
  if (before.meta.agent !== after.meta.agent) warnings.push(`different agents: ${before.meta.agent} vs ${after.meta.agent}`);
  for (const [file, hash] of Object.entries(after.meta.suites)) {
    if (before.meta.suites[file] && before.meta.suites[file] !== hash) warnings.push(`${file} changed between the runs: its cases differ, so scores aren't like for like`);
  }
  if (after.meta.partial) warnings.push(`${after.label} stopped early: it's partial`);
  if (before.meta.partial) warnings.push(`${before.label} stopped early: it's partial`);

  // Only cases present on both sides are compared.
  const keys = Object.keys(after.cases).filter((k) => before.cases[k]);
  const dropped = Object.keys(before.cases).filter((k) => !after.cases[k]).length;
  const added = Object.keys(after.cases).filter((k) => !before.cases[k]).length;
  if (dropped || added) warnings.push(`${added} case(s) only in ${after.label}, ${dropped} only in ${before.label}: left out of the comparison`);

  const sum = (side: Side, ks: string[]) => ks.reduce((acc, k) => ({ p: acc.p + side.cases[k].passes, n: acc.n + side.cases[k].trials }), { p: 0, n: 0 });
  const b = sum(before, keys);
  const a = sum(after, keys);
  const overall = compareRates(b.p, b.n, a.p, a.n, alpha);

  const subjectNames = [...new Set(keys.map((k) => subjectOf(k, after)))].sort();
  const subjects = subjectNames.map((subject) => {
    const ks = keys.filter((k) => subjectOf(k, after) === subject);
    const bs = sum(before, ks);
    const as = sum(after, ks);
    return { subject, changed: (before.meta.subjects[subject] ?? '') !== (after.meta.subjects[subject] ?? ''), ...compareRates(bs.p, bs.n, as.p, as.n, alpha) };
  });

  const flips = keys
    .map((key) => ({ key, before: before.cases[key].passes / before.cases[key].trials, after: after.cases[key].passes / after.cases[key].trials }))
    .filter((f) => Math.abs(f.after - f.before) >= 0.5)
    .sort((x, y) => (x.after - x.before) - (y.after - y.before));
  return { before, after, overall, subjects, flips, warnings };
}

const verdictText = (c: Comparison) => c.verdict === 'same' ? 'within chance' : `${c.verdict} (p=${c.p.toFixed(3)})`;

export function formatCompare(c: CompareResult): string {
  const lines: string[] = [];
  lines.push(`before: ${c.before.label}`, `after:  ${c.after.label}`, '');
  lines.push(table(['subject', 'before', 'after', 'change', 'verdict', 'definition'], c.subjects.map((s) => [
    s.subject, `${pct(s.before.rate)} (${s.before.passes}/${s.before.n})`, `${pct(s.after.rate)} (${s.after.passes}/${s.after.n})`,
    `${s.delta >= 0 ? '+' : ''}${Math.round(s.delta * 100)} pts`, verdictText(s), s.changed ? 'changed' : 'same',
  ])));
  lines.push('', `overall: ${pct(c.overall.before.rate)} → ${pct(c.overall.after.rate)}, ${verdictText(c.overall)}`);
  const eff = (side: Side) => {
    const rs = (side.results ?? []).filter((r) => r.variant === 'with');
    if (!rs.length) return null;
    const avg = (f: (r: TrialResult) => number) => rs.reduce((a, r) => a + f(r), 0) / rs.length;
    return `${usd(avg((r) => r.output.costUsd))} per trial, ${avg((r) => r.output.turns).toFixed(1)} turns, ${avg((r) => r.output.durationSec).toFixed(0)}s`;
  };
  const eb = eff(c.before);
  const ea = eff(c.after);
  if (eb && ea) lines.push(`efficiency: ${eb} → ${ea}`);
  if (c.flips.length) {
    lines.push('', 'cases that moved the most:');
    for (const f of c.flips) lines.push(`  ${f.after > f.before ? '▲' : '▼'} ${f.key}: ${pct(f.before)} → ${pct(f.after)}`);
  }
  if (c.warnings.length) lines.push('', ...c.warnings.map((w) => `⚠ ${w}`));
  lines.push('', '"within chance" means the difference could be luck at this sample size. More repeats narrow it.');
  return lines.join('\n');
}

export interface GateResult {
  ok: boolean;
  reasons: string[];
}

/** Fail on any subject (or the whole run) that got worse by more than chance, or fell under minRate. */
export function gate(c: CompareResult, run: LoadedRun, minRate?: number): GateResult {
  const reasons: string[] = [];
  if (run.meta.partial) reasons.push('the run is partial; a gate needs a complete run');
  for (const s of c.subjects) if (s.verdict === 'worse') reasons.push(`${s.subject} regressed: ${pct(s.before.rate)} → ${pct(s.after.rate)} (p=${s.p.toFixed(3)})`);
  if (c.overall.verdict === 'worse') reasons.push(`overall regressed: ${pct(c.overall.before.rate)} → ${pct(c.overall.after.rate)}`);
  if (minRate !== undefined) {
    for (const s of summarize(run).subjects) if (s.rate < minRate) reasons.push(`${s.subject} is at ${pct(s.rate)}, under the minimum ${pct(minRate)}`);
  }
  return { ok: reasons.length === 0, reasons };
}

export function formatRun(run: LoadedRun): string {
  const s = summarize(run);
  const lines = [
    `run ${s.id} · ${run.meta.agent} / ${s.model}${s.gitSha ? ` · commit ${s.gitSha}` : ''}${run.meta.partial ? ' · PARTIAL' : ''}`,
    '',
    table(['subject', 'type', 'pass rate', '95% range', 'trigger', 'task', 'cost', 'avg turns'], s.subjects.map((x) => [
      x.subject, x.type, `${pct(x.rate)} (${x.passes}/${x.trials})`, `${pct(x.low)}–${pct(x.high)}`,
      x.trigger.trials ? `${x.trigger.passes}/${x.trigger.trials}` : '—', x.task.trials ? `${x.task.passes}/${x.task.trials}` : '—',
      usd(x.costUsd), x.avgTurns.toFixed(1),
    ])),
    '',
    `overall: ${pct(s.overall.rate)} (${s.overall.passes}/${s.overall.trials}), 95% range ${pct(s.overall.low)}–${pct(s.overall.high)}, cost ${usd(s.overall.costUsd)}${run.meta.adapter === 'claude-code' ? ' (Claude Code\'s estimate at API prices; on a subscription it counts toward plan limits instead)' : ''}`,
  ];
  const failing = Object.entries(caseTotals(run.results)).filter(([, v]) => v.passes < v.trials);
  if (failing.length) {
    lines.push('', 'cases with failures:');
    for (const [k, v] of failing) {
      const r = run.results.find((x) => `${x.suite}::${x.caseId}` === k && !x.pass && x.variant === 'with');
      const why = r?.checks.filter((c) => !c.pass).map((c) => c.detail).join('; ') ?? '';
      lines.push(`  ${k}: ${v.passes}/${v.trials} passed${why ? ` — ${why.slice(0, 200)}` : ''}`);
    }
  }
  return lines.join('\n');
}
