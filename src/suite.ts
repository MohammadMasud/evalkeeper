// Eval suites: one JSON file per subject, in the project's evals folder (default `evals/`).
//
//   {
//     "subject": { "type": "skill", "name": "release-notes" },
//     "cases": [
//       { "id": "asks-for-notes", "type": "trigger", "prompt": "Write release notes for v2", "expect": "used" },
//       { "id": "near-miss",      "type": "trigger", "prompt": "What is semver?",            "expect": "not_used" },
//       { "id": "format",         "type": "task",    "prompt": "...", "checks": [ { "type": "regex", "pattern": "^## v2" } ] }
//     ]
//   }
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { Check, EvalCase, Suite } from './types.ts';
import { sha256 } from './util.ts';

const CHECK_TYPES = new Set(['contains', 'not_contains', 'regex', 'not_regex', 'file_exists', 'file_contains', 'command', 'judge', 'max_turns', 'max_cost', 'max_duration', 'used', 'not_used']);

export class SuiteError extends Error {}

function fail(file: string, msg: string): never {
  throw new SuiteError(`${file}: ${msg}`);
}

function validateCheck(file: string, caseId: string, c: Check, i: number): void {
  const where = `case "${caseId}", check ${i + 1}`;
  if (!CHECK_TYPES.has(c.type)) fail(file, `${where}: unknown check type "${c.type}"`);
  const need = (field: keyof Check) => { if (c[field] === undefined || c[field] === '') fail(file, `${where} (${c.type}) needs "${field}"`); };
  if (c.type === 'contains' || c.type === 'not_contains') need('text');
  if (c.type === 'regex' || c.type === 'not_regex') {
    need('pattern');
    try { new RegExp(c.pattern!, c.flags); } catch (e) { fail(file, `${where}: bad regex: ${(e as Error).message}`); }
  }
  if (c.type === 'file_exists') need('path');
  if (c.type === 'file_contains') { need('path'); if (!c.text && !c.pattern) fail(file, `${where} (file_contains) needs "text" or "pattern"`); }
  if (c.type === 'command') need('run');
  if (c.type === 'judge') need('rubric');
  if (c.type === 'max_turns' || c.type === 'max_cost' || c.type === 'max_duration') {
    if (typeof c.value !== 'number') fail(file, `${where} (${c.type}) needs a numeric "value"`);
  }
}

export function parseSuite(file: string, text: string, root = ''): Suite {
  const rel = root ? relative(root, file) : file;
  let raw: { subject?: { type?: string; name?: string }; cases?: EvalCase[] };
  try { raw = JSON.parse(text); } catch (e) { fail(rel, `not valid JSON: ${(e as Error).message}`); }
  const s = raw.subject;
  if (!s || !s.name || !['skill', 'subagent', 'agent'].includes(s.type ?? '')) fail(rel, '"subject" needs a "type" (skill, subagent or agent) and a "name"');
  if (!Array.isArray(raw.cases) || raw.cases.length === 0) fail(rel, '"cases" must be a non-empty list');
  const ids = new Set<string>();
  for (const c of raw.cases) {
    if (!c.id || typeof c.id !== 'string') fail(rel, 'every case needs an "id"');
    if (ids.has(c.id)) fail(rel, `duplicate case id "${c.id}"`);
    ids.add(c.id);
    if (c.type !== 'trigger' && c.type !== 'task') fail(rel, `case "${c.id}": "type" must be "trigger" or "task"`);
    if (!c.prompt) fail(rel, `case "${c.id}" needs a "prompt"`);
    if (c.type === 'trigger') {
      if (s.type === 'agent') fail(rel, `case "${c.id}": trigger cases need a skill or subagent subject; a whole agent is always "used"`);
      if (c.expect !== 'used' && c.expect !== 'not_used') fail(rel, `trigger case "${c.id}" needs "expect": "used" or "not_used"`);
    }
    if (c.type === 'task' && (!c.checks || c.checks.length === 0)) fail(rel, `task case "${c.id}" needs at least one check`);
    (c.checks ?? []).forEach((ch, i) => validateCheck(rel, c.id, ch, i));
    if (c.workspace && c.workspace !== 'empty' && c.workspace !== 'project') fail(rel, `case "${c.id}": "workspace" must be "empty" or "project"`);
  }
  return { file: rel, subject: { type: s.type as Suite['subject']['type'], name: s.name }, cases: raw.cases, hash: sha256(text).slice(0, 12) };
}

export function loadSuites(root: string, evalsDir: string): Suite[] {
  const dir = join(root, evalsDir);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.eval.json'))
    .sort()
    .map((f) => parseSuite(join(dir, f), readFileSync(join(dir, f), 'utf8'), root));
}
