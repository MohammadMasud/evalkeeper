// The Claude Code CLI, run headless:  claude -p --output-format stream-json --verbose
// Skill and subagent use is read from the event stream: a `Skill` tool call names the skill,
// an `Agent` (or older `Task`) tool call names the subagent in `subagent_type`.
import type { AgentConfig } from '../config.ts';
import type { AgentOutput } from '../types.ts';
import { exec, tail } from '../util.ts';
import type { AgentAdapter, RunOptions } from './index.ts';

export interface StreamSummary {
  text: string;
  skillsUsed: string[];
  agentsUsed: string[];
  turns: number;
  costUsd: number;
  error?: string;
  sawResult: boolean;
}

/** Parse Claude Code's stream-json output. Exported for tests. */
export function parseStream(stdout: string): StreamSummary {
  const skills = new Set<string>();
  const agents = new Set<string>();
  const results: string[] = [];
  let turns = 0;
  let cost = 0;
  let error: string | undefined;
  let sawResult = false;
  for (const line of stdout.split('\n')) {
    if (!line.trim().startsWith('{')) continue;
    let ev: Record<string, any>;
    try { ev = JSON.parse(line); } catch { continue; }
    if (ev.type === 'assistant') {
      for (const block of ev.message?.content ?? []) {
        if (block?.type !== 'tool_use') continue;
        if (block.name === 'Skill' && block.input?.skill) skills.add(String(block.input.skill));
        if ((block.name === 'Agent' || block.name === 'Task') && block.input?.subagent_type) agents.add(String(block.input.subagent_type));
      }
    }
    if (ev.type === 'result') {
      // A run can end in more than one result event (e.g. when a background subagent reports back later).
      sawResult = true;
      if (typeof ev.result === 'string' && ev.result) results.push(ev.result);
      turns += Number(ev.num_turns ?? 0);
      cost += Number(ev.total_cost_usd ?? 0);
      if (ev.is_error || (ev.subtype && ev.subtype !== 'success')) error = `${ev.subtype ?? 'error'}${ev.result ? `: ${String(ev.result).slice(0, 300)}` : ''}`;
    }
  }
  return { text: results.join('\n\n'), skillsUsed: [...skills], agentsUsed: [...agents], turns, costUsd: cost, error, sawResult };
}

export function claudeArgs(cfg: AgentConfig, opts: RunOptions = {}): string[] {
  const args = ['-p', '--output-format', 'stream-json', '--verbose',
    // Only the workspace's own settings, no MCP servers, and no saved session (so eval runs don't count as real usage).
    '--setting-sources', 'project', '--strict-mcp-config', '--no-session-persistence'];
  const model = opts.model ?? cfg.model;
  if (model) args.push('--model', model);
  if (opts.noTools) {
    args.push('--tools', '');
  } else {
    if (cfg.permissionMode) args.push('--permission-mode', cfg.permissionMode);
    if (cfg.allowedTools?.length) args.push('--allowedTools', ...cfg.allowedTools);
  }
  if (cfg.maxBudgetUsd) args.push('--max-budget-usd', String(cfg.maxBudgetUsd));
  args.push(...(cfg.extraArgs ?? []));
  return args;
}

export function claudeCode(cfg: AgentConfig): AgentAdapter {
  const bin = cfg.bin ?? 'claude';
  return {
    adapter: 'claude-code',
    model: cfg.model ?? 'default',
    async version() {
      const r = await exec(bin, ['--version'], { timeoutSec: 30 });
      return r.code === 0 ? r.stdout.trim() : null;
    },
    async run(prompt, workspace, opts = {}): Promise<AgentOutput> {
      const started = Date.now();
      const r = await exec(bin, claudeArgs(cfg, opts), { cwd: workspace, input: prompt, timeoutSec: opts.timeoutSec ?? cfg.timeoutSec ?? 600 });
      const s = parseStream(r.stdout);
      const durationSec = (Date.now() - started) / 1000;
      let error = s.error;
      if (r.timedOut) error = `timed out after ${opts.timeoutSec ?? cfg.timeoutSec ?? 600}s`;
      else if (!s.sawResult) error = `claude exited ${r.code} without a result: ${tail(r.stderr || r.stdout, 500)}`;
      return { ok: !error, text: s.text, skillsUsed: s.skillsUsed, agentsUsed: s.agentsUsed, turns: s.turns, costUsd: s.costUsd, durationSec, error, log: r.stdout + (r.stderr ? `\n--- stderr\n${r.stderr}` : '') };
    },
  };
}
