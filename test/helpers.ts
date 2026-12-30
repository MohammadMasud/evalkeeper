import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { defaultConfig, type Config } from '../src/config.ts';

export function tmp(prefix = 'ek-test-'): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function write(root: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), content);
  }
}

export const SKILL_NOTES = `---
name: release-notes
description: Formats release notes in the team's changelog style.
---
Write \`## [version] - date\` and end bullets with the ticket in parentheses.
`;

export const SKILL_HELLO = `---
name: python-hello
description: Use when the user asks for a hello world program in Python.
---
print("Hello, world!")
`;

export const AGENT_TODO = `---
name: todo-finder
description: Use this agent to find TODO and FIXME comments across the codebase.
tools: Read, Grep
---
List them as path:line: text.
`;

/** A project with two skills and a subagent, suites for each, and a fake agent script:
 *  - release-notes helps: with it the format is right, without it it is wrong (a "keep").
 *  - python-hello is a no-op: the answer is right with or without it.
 *  - todo-finder is never picked up (a "dead" subagent).                                        */
export function makeProject(opts: { repeats?: number } = {}): { root: string; cfg: Config; script: string } {
  const root = tmp();
  write(root, {
    '.claude/skills/release-notes/SKILL.md': SKILL_NOTES,
    '.claude/skills/python-hello/SKILL.md': SKILL_HELLO,
    '.claude/agents/todo-finder.md': AGENT_TODO,
    'evals/release-notes.eval.json': JSON.stringify({
      subject: { type: 'skill', name: 'release-notes' },
      cases: [
        { id: 'trigger', type: 'trigger', prompt: 'Write release notes for 2.0', expect: 'used' },
        { id: 'near-miss', type: 'trigger', prompt: 'What is semver?', expect: 'not_used' },
        { id: 'format', type: 'task', prompt: 'Write release notes for 2.0 into the changelog', checks: [{ type: 'file_contains', path: 'CHANGELOG.md', pattern: '^## \\[2\\.0\\]', flags: 'm' }] },
        { id: 'format-holdout', type: 'task', tags: ['holdout'], prompt: 'Release notes for 2.0 please, in the changelog', checks: [{ type: 'file_contains', path: 'CHANGELOG.md', text: '(ENG-1)' }] },
      ],
    }),
    'evals/python-hello.eval.json': JSON.stringify({
      subject: { type: 'skill', name: 'python-hello' },
      cases: [
        { id: 'trigger', type: 'trigger', prompt: 'hello world in Python', expect: 'used' },
        { id: 'runs', type: 'task', prompt: 'create hello.py printing hello', checks: [{ type: 'file_contains', path: 'hello.py', text: 'Hello, world!' }] },
      ],
    }),
    'evals/todo-finder.eval.json': JSON.stringify({
      subject: { type: 'subagent', name: 'todo-finder' },
      cases: [
        { id: 'trigger', type: 'trigger', prompt: 'find the TODO comments', expect: 'used' },
        { id: 'list', type: 'task', prompt: 'list TODO comments as path:line', checks: [{ type: 'regex', pattern: 'a\\.py:1' }] },
      ],
    }),
  });
  const script = join(root, 'fake.json');
  writeFileSync(script, JSON.stringify({
    rules: [
      { match: 'You are grading', text: '{"pass": true, "reason": "meets the rubric"}' },
      { match: 'release notes', needs: '.claude/skills/release-notes', skillsUsed: ['release-notes'], files: { 'CHANGELOG.md': '## [2.0] - 2026-01-01\n\n### Added\n- Thing (ENG-1)\n' }, text: 'Done.', costUsd: 0.01, turns: 3 },
      { match: 'release notes', files: { 'CHANGELOG.md': 'Version 2.0: new thing!\n' }, text: 'Done.', costUsd: 0.01, turns: 2 },
      { match: 'hello', needs: '.claude/skills/python-hello', skillsUsed: ['python-hello'], files: { 'hello.py': 'print("Hello, world!")\n' }, text: 'Created.' },
      { match: 'hello', files: { 'hello.py': 'print("Hello, world!")\n' }, text: 'Created.' },
      { match: 'TODO', text: 'a.py:1: fix me' },
      { match: 'semver', text: 'Semantic versioning.' },
    ],
    default: { text: 'ok' },
  }));
  const cfg = defaultConfig();
  cfg.agents = { fake: { adapter: 'fake', script }, judge: { adapter: 'fake', script } };
  cfg.agent = 'fake';
  cfg.judge = { agent: 'judge' };
  cfg.improver = { agent: 'judge' };
  cfg.repeats = opts.repeats ?? 3;
  cfg.concurrency = 4;
  return { root, cfg, script };
}
