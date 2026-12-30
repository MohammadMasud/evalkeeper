// Static checks that need no model: is each skill or subagent well-formed, covered by evals, and still
// pointing at things that exist? Catches the slow rot of a skill whose repo moved on.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { discover, parseFrontmatter } from './discover.ts';
import type { Subject, Suite } from './types.ts';

export interface LintIssue {
  subject: string;
  level: 'error' | 'warn';
  code: 'no-description' | 'short-description' | 'long-description' | 'name-mismatch' | 'stale-reference' | 'no-evals'
    | 'no-trigger-cases' | 'no-negative-cases' | 'no-task-cases' | 'overlap' | 'orphan-suite';
  message: string;
}

function definitionFile(root: string, s: Subject): string {
  return s.type === 'skill' ? join(root, s.path!, 'SKILL.md') : join(root, s.path!);
}

/** Paths a skill tells the agent to use: `scripts/x.sh`, `docs/api.md`, `./tools/run.py`. */
export function referencedPaths(body: string): string[] {
  const out = new Set<string>();
  for (const m of body.matchAll(/`([^`\s]+)`/g)) {
    const p = m[1].replace(/^\.\//, '');
    if (/^(https?:|[a-z]+:\/\/|\$|~|-)/.test(p) || p.includes('*') || p.includes('{')) continue;
    // Only paths with a folder: a bare `CHANGELOG.md` is usually something the skill creates, not something it needs.
    if (p.includes('/') && !p.endsWith('/') && /^[\w./-]+$/.test(p) && /\.[a-z]{1,5}$|^(scripts|bin|tools|references|docs)\//.test(p)) out.add(p);
  }
  return [...out];
}

function words(s: string): Set<string> {
  const stop = new Set(['the', 'a', 'an', 'and', 'or', 'to', 'of', 'for', 'when', 'use', 'this', 'that', 'with', 'in', 'on', 'is', 'it', 'user', 'asks', 'any', 'be', 'by']);
  return new Set(s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !stop.has(w)));
}

export function similarity(a: string, b: string): number {
  const A = words(a);
  const B = words(b);
  if (!A.size || !B.size) return 0;
  const inter = [...A].filter((w) => B.has(w)).length;
  return inter / (A.size + B.size - inter);
}

export function lint(root: string, suites: Suite[]): LintIssue[] {
  const issues: LintIssue[] = [];
  const subjects = discover(root);
  for (const s of subjects) {
    const file = definitionFile(root, s);
    const fm = parseFrontmatter(readFileSync(file, 'utf8'));
    const desc = fm.data.description ?? '';
    const add = (level: LintIssue['level'], code: LintIssue['code'], message: string) => issues.push({ subject: s.name, level, code, message });
    if (!desc) add('error', 'no-description', 'no "description" in the frontmatter: the agent decides when to use it from that alone');
    else if (desc.length < 40) add('warn', 'short-description', `description is ${desc.length} characters: say what it does and when to use it`);
    else if (desc.length > 1024) add('warn', 'long-description', `description is ${desc.length} characters; keep it under 1024`);
    if (s.type === 'skill' && fm.data.name && fm.data.name !== s.path!.split('/').pop()) add('warn', 'name-mismatch', `frontmatter name "${fm.data.name}" differs from its folder "${s.path!.split('/').pop()}"`);
    const base = s.type === 'skill' ? join(root, s.path!) : root;
    for (const ref of referencedPaths(fm.body)) {
      if (!existsSync(join(base, ref)) && !existsSync(join(root, ref))) add('warn', 'stale-reference', `mentions \`${ref}\`, which doesn't exist`);
    }
    const mine = suites.filter((x) => x.subject.name === s.name);
    if (!mine.length) add('warn', 'no-evals', `no eval suite: add ${'evals/' + s.name + '.eval.json'} (try \`evalkeeper draft ${s.name}\`)`);
    else {
      const cases = mine.flatMap((x) => x.cases);
      if (!cases.some((c) => c.type === 'trigger' && c.expect === 'used')) add('warn', 'no-trigger-cases', 'no trigger case that expects it to be used');
      if (!cases.some((c) => c.type === 'trigger' && c.expect === 'not_used')) add('warn', 'no-negative-cases', 'no near-miss case (expect "not_used"): over-triggering goes unnoticed');
      if (!cases.some((c) => c.type === 'task')) add('warn', 'no-task-cases', 'no task case: its value (and whether it is a no-op) can\'t be measured');
    }
  }
  for (let i = 0; i < subjects.length; i++) {
    for (let j = i + 1; j < subjects.length; j++) {
      const a = subjects[i];
      const b = subjects[j];
      const sim = similarity(a.description ?? '', b.description ?? '');
      if (sim >= 0.5) issues.push({ subject: a.name, level: 'warn', code: 'overlap', message: `description overlaps ${Math.round(sim * 100)}% with "${b.name}": the agent may pick the wrong one` });
    }
  }
  const names = new Set(subjects.map((s) => s.name));
  for (const s of suites) {
    if (s.subject.type !== 'agent' && !names.has(s.subject.name)) issues.push({ subject: s.subject.name, level: 'error', code: 'orphan-suite', message: `${s.file} tests a ${s.subject.type} that no longer exists` });
  }
  return issues;
}

export function lastModifiedDays(root: string, s: Subject): number | null {
  const f = definitionFile(root, s);
  if (!existsSync(f)) return null;
  return Math.floor((Date.now() - statSync(f).mtimeMs) / 86400000);
}
