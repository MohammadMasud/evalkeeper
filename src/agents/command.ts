// Any agent that runs from the command line: Codex, Gemini CLI, Aider, an in-house bot...
//
//   "agents": { "my-bot": { "adapter": "command", "command": "my-bot run --quiet {{prompt}}",
//                           "usedPatterns": { "release-notes": "loaded skill release-notes" } } }
//
// The command runs in the trial's workspace with EVALKEEPER_WORKSPACE and EVALKEEPER_PROMPT set.
// Its stdout is the answer. If stdout is JSON with a `text` (or `result`) field, that field is the answer,
// and optional `skillsUsed`, `agentsUsed`, `turns`, `costUsd` fields are used as well.
import type { AgentConfig } from '../config.ts';
import type { AgentOutput } from '../types.ts';
import { exec } from '../util.ts';
import type { AgentAdapter } from './index.ts';

export function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

export function parseCommandOutput(stdout: string, stderr: string, usedPatterns: Record<string, string> = {}): Omit<AgentOutput, 'ok' | 'durationSec'> {
  let text = stdout.trim();
  let skillsUsed: string[] = [];
  let agentsUsed: string[] = [];
  let turns = 0;
  let costUsd = 0;
  if (text.startsWith('{')) {
    try {
      const j = JSON.parse(text);
      if (typeof j.text === 'string' || typeof j.result === 'string') {
        text = j.text ?? j.result;
        skillsUsed = Array.isArray(j.skillsUsed) ? j.skillsUsed.map(String) : [];
        agentsUsed = Array.isArray(j.agentsUsed) ? j.agentsUsed.map(String) : [];
        turns = Number(j.turns ?? 0);
        costUsd = Number(j.costUsd ?? 0);
      }
    } catch { /* plain text that happens to start with { */ }
  }
  const haystack = `${stdout}\n${stderr}`;
  for (const [name, pattern] of Object.entries(usedPatterns)) {
    if (new RegExp(pattern, 'm').test(haystack) && !skillsUsed.includes(name)) skillsUsed.push(name);
  }
  return { text, skillsUsed, agentsUsed, turns, costUsd };
}

export function command(name: string, cfg: AgentConfig): AgentAdapter {
  if (!cfg.command) throw new Error(`agent "${name}": the command adapter needs "command"`);
  const template = cfg.command;
  return {
    adapter: 'command',
    model: cfg.model ?? name,
    async version() {
      return null;
    },
    async run(prompt, workspace, opts = {}): Promise<AgentOutput> {
      const started = Date.now();
      const viaArg = template.includes('{{prompt}}');
      const cmd = viaArg ? template.split('{{prompt}}').join(shellQuote(prompt)) : template;
      const timeoutSec = opts.timeoutSec ?? cfg.timeoutSec ?? 600;
      const r = await exec('bash', ['-lc', cmd], {
        cwd: workspace,
        input: viaArg ? '' : prompt,
        timeoutSec,
        env: { ...process.env, EVALKEEPER_WORKSPACE: workspace, EVALKEEPER_PROMPT: prompt, ...(opts.model ? { EVALKEEPER_MODEL: opts.model } : {}) },
      });
      const parsed = parseCommandOutput(r.stdout, r.stderr, cfg.usedPatterns);
      const error = r.timedOut ? `timed out after ${timeoutSec}s` : r.code !== 0 ? `exited ${r.code}: ${r.stderr.slice(-300)}` : undefined;
      return { ok: !error, ...parsed, durationSec: (Date.now() - started) / 1000, error, log: `${r.stdout}\n--- stderr\n${r.stderr}` };
    },
  };
}
