// Pruning: find the skills and subagents that no longer earn their place.
//
// The core test is ablation. Each task case runs twice per trial: once as the project is, once with the
// subject removed. If the agent does just as well without it, the subject is a no-op: the model already
// does this on its own (perhaps a newer model learned it), and the skill only costs context and attention.
//
// Verdicts, first match wins:
//   harmful    tasks go better WITHOUT it, by more than chance          → prune
//   no-op      the agent already passes without it (≥ passBar), and     → prune
//              the skill adds less than minUplift
//   failing    tasks fail with AND without it: it doesn't work yet      → fix (it may be worth it once it works)
//   dead       never picked up on prompts that should use it            → fix its description, or prune
//   untested   no task cases, so its value can't be measured            → write task evals
//   keep       measurably helps
// Real usage (from session transcripts) and lint findings are shown alongside, to back the decision.
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Config } from './config.ts';
import { discover } from './discover.ts';
import { lint } from './lint.ts';
import { compareRates } from './stats.ts';
import type { LoadedRun } from './store.ts';
import type { Subject, Suite } from './types.ts';
import { pct, table } from './util.ts';
import type { UsageReport } from './usage.ts';

export type Verdict = 'harmful' | 'no-op' | 'failing' | 'dead' | 'untested' | 'keep';

export interface PruneRow {
  subject: string;
  type: string;
  verdict: Verdict;
  action: 'PRUNE' | 'FIX' | 'WRITE EVALS' | 'KEEP';
  withRate: number | null;
  withoutRate: number | null;
  uplift: number | null;
  p: number | null;
  triggerRecall: number | null;
  falseTriggers: number | null;
  uses: number | null;
  issues: string[];
  reason: string;
}

export function analyze(root: string, cfg: Config, run: LoadedRun, suites: Suite[], usage: UsageReport | null): PruneRow[] {
  const lintIssues = lint(root, suites);
  return discover(root).map((s): PruneRow => {
    const rs = run.results.filter((r) => r.subject === s.name);
    const task = (variant: 'with' | 'without') => rs.filter((r) => r.caseType === 'task' && r.variant === variant);
    const withT = task('with');
    const withoutT = task('without');
    const pos = rs.filter((r) => r.caseType === 'trigger' && r.checks.some((c) => c.check.type === 'used'));
    const neg = rs.filter((r) => r.caseType === 'trigger' && r.checks.some((c) => c.check.type === 'not_used'));
    const rate = (xs: typeof rs) => (xs.length ? xs.filter((r) => r.pass).length / xs.length : null);
    const triggerRecall = rate(pos);
    const falseTriggers = neg.length ? neg.filter((r) => !r.pass).length / neg.length : null;
    const u = usage ? usage.stats.filter((x) => x.name === s.name).reduce((a, x) => a + x.uses, 0) : null;
    const issues = lintIssues.filter((i) => i.subject === s.name && i.code !== 'no-evals').map((i) => i.message);

    let verdict: Verdict;
    let reason: string;
    let withRate: number | null = null;
    let withoutRate: number | null = null;
    let uplift: number | null = null;
    let p: number | null = null;
    if (withT.length && withoutT.length) {
      const c = compareRates(withoutT.filter((r) => r.pass).length, withoutT.length, withT.filter((r) => r.pass).length, withT.length, cfg.alpha);
      withRate = c.after.rate;
      withoutRate = c.before.rate;
      uplift = c.delta;
      p = c.p;
      if (c.verdict === 'worse') { verdict = 'harmful'; reason = `tasks pass more often without it (${pct(withoutRate)} vs ${pct(withRate)}, p=${p.toFixed(3)})`; }
      else if (uplift < cfg.prune.minUplift && withoutRate >= cfg.prune.passBar) { verdict = 'no-op'; reason = `the agent does as well without it (${pct(withoutRate)} without, ${pct(withRate)} with)`; }
      else if (uplift < cfg.prune.minUplift) { verdict = 'failing'; reason = `tasks fail with or without it (${pct(withRate)} with, ${pct(withoutRate)} without): fix it before judging its value${triggerRecall === 0 ? '; it is also never picked up' : ''}`; }
      else if (triggerRecall === 0) { verdict = 'dead'; reason = 'it helps when present, but the agent never picks it up on its own'; }
      else { verdict = 'keep'; reason = `raises the task pass rate from ${pct(withoutRate)} to ${pct(withRate)}${c.verdict === 'better' ? '' : ' (within chance: add repeats to confirm)'}`; }
    } else if (triggerRecall === 0) {
      verdict = 'dead'; reason = 'never used on prompts that should use it';
    } else {
      verdict = 'untested'; reason = withT.length ? 'run with --ablation to measure its value' : 'no task cases: its value can\'t be measured';
    }
    const action = verdict === 'harmful' || verdict === 'no-op' ? 'PRUNE' : verdict === 'dead' || verdict === 'failing' ? 'FIX' : verdict === 'untested' ? 'WRITE EVALS' : 'KEEP';
    return { subject: s.name, type: s.type, verdict, action, withRate, withoutRate, uplift, p, triggerRecall, falseTriggers, uses: u, issues, reason };
  });
}

export function formatPrune(rows: PruneRow[], usage: UsageReport | null): string {
  const f = (x: number | null) => (x === null ? '—' : pct(x));
  const lines = [table(['subject', 'action', 'verdict', 'with', 'without', 'uplift', 'trigger', 'false trig.', 'real uses'], rows.map((r) => [
    r.subject, r.action, r.verdict, f(r.withRate), f(r.withoutRate), r.uplift === null ? '—' : `${r.uplift >= 0 ? '+' : ''}${Math.round(r.uplift * 100)} pts`,
    f(r.triggerRecall), f(r.falseTriggers), r.uses === null ? '—' : String(r.uses),
  ]))];
  lines.push('');
  for (const r of rows) {
    lines.push(`${r.subject}: ${r.reason}`);
    for (const i of r.issues) lines.push(`    ⚠ ${i}`);
  }
  if (usage) lines.push('', `real uses: last ${usage.days} days, ${usage.sessionsScanned} session(s) in this project`);
  lines.push('', 'PRUNE suggestions are reversible: `evalkeeper prune --apply` moves them to .claude/archive/, `evalkeeper restore <name>` brings one back.');
  return lines.join('\n');
}

export function archivePath(root: string, s: Subject): string {
  return join(root, '.claude', 'archive', s.type === 'skill' ? 'skills' : 'agents', s.path!.split('/').pop()!);
}

export function archive(root: string, s: Subject): string {
  const to = archivePath(root, s);
  if (existsSync(to)) rmSync(to, { recursive: true, force: true });
  mkdirSync(dirname(to), { recursive: true });
  cpSync(join(root, s.path!), to, { recursive: true });
  rmSync(join(root, s.path!), { recursive: true, force: true });
  return to;
}

export function restore(root: string, name: string): string {
  for (const kind of ['skills', 'agents'] as const) {
    const base = join(root, '.claude', 'archive', kind);
    const candidates = kind === 'skills' ? [join(base, name)] : [join(base, `${name}.md`)];
    for (const from of candidates) {
      if (!existsSync(from)) continue;
      const to = join(root, '.claude', kind, from.split('/').pop()!);
      if (existsSync(to)) throw new Error(`${to} already exists`);
      mkdirSync(dirname(to), { recursive: true });
      cpSync(from, to, { recursive: true });
      rmSync(from, { recursive: true, force: true });
      return to;
    }
  }
  throw new Error(`nothing named "${name}" in .claude/archive/`);
}
