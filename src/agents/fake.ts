// A scripted agent for tests and demos: no model, no cost, fully repeatable.
//
// Script (JSON): { "rules": [ {
//   "match": "release notes",                 // regex on the prompt (case-insensitive)
//   "needs": ".claude/skills/release-notes",  // optional: applies only if the path exists in the workspace;
//                                             // "path#text" also requires the file to contain text
//   "text": "## v2 ...", "skillsUsed": ["release-notes"], "files": { "NOTES.md": "..." },
//   "costUsd": 0.01, "turns": 2,
//   "flaky": 0.5                              // optional: fail this share of trials (seeded by the prompt and a counter)
// } ], "default": { "text": "I can't help with that." } }
//
// Rules are tried in order; the first that matches (and whose `needs` exists) wins.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { AgentConfig } from '../config.ts';
import type { AgentOutput } from '../types.ts';
import { sha256 } from '../util.ts';
import type { AgentAdapter } from './index.ts';

interface Rule {
  match?: string;
  needs?: string;
  text?: string;
  skillsUsed?: string[];
  agentsUsed?: string[];
  files?: Record<string, string>;
  costUsd?: number;
  turns?: number;
  flaky?: number;
  error?: string;
}

const counters = new Map<string, number>();

export function fake(cfg: AgentConfig): AgentAdapter {
  const scriptPath = cfg.script ?? process.env.EVALKEEPER_FAKE_SCRIPT;
  if (!scriptPath) throw new Error('the fake adapter needs "script" (or EVALKEEPER_FAKE_SCRIPT)');
  return {
    adapter: 'fake',
    model: cfg.model ?? 'fake',
    async version() {
      return 'fake-1';
    },
    async run(prompt, workspace): Promise<AgentOutput> {
      const script = JSON.parse(readFileSync(scriptPath, 'utf8')) as { rules: Rule[]; default?: Rule };
      const has = (need: string) => {
        const [path, text] = need.split('#');
        const p = join(workspace, path);
        if (!existsSync(p)) return false;
        return text === undefined || (statSync(p).isFile() && readFileSync(p, 'utf8').includes(text));
      };
      const rule = script.rules.find((r) => (!r.match || new RegExp(r.match, 'i').test(prompt)) && (!r.needs || has(r.needs))) ?? script.default ?? { text: '' };
      let pass = true;
      if (rule.flaky) {
        const key = `${scriptPath}:${prompt}`;
        const n = (counters.get(key) ?? 0) + 1;
        counters.set(key, n);
        pass = parseInt(sha256(`${key}:${n}`).slice(0, 8), 16) / 0xffffffff >= rule.flaky;
      }
      for (const [rel, content] of Object.entries(rule.files ?? {})) {
        mkdirSync(dirname(join(workspace, rel)), { recursive: true });
        writeFileSync(join(workspace, rel), content);
      }
      return {
        ok: !rule.error,
        text: pass ? (rule.text ?? '') : 'Sorry, I lost track of the task.',
        skillsUsed: rule.skillsUsed ?? [],
        agentsUsed: rule.agentsUsed ?? [],
        turns: rule.turns ?? 1,
        costUsd: rule.costUsd ?? 0,
        durationSec: 0.01,
        error: rule.error,
      };
    },
  };
}
