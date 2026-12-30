// evalkeeper.config.json in the project root. Every field is optional.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface AgentConfig {
  /** claude-code: the Claude Code CLI. command: any CLI agent. fake: scripted, for tests. */
  adapter: 'claude-code' | 'command' | 'fake';
  // claude-code
  model?: string;
  bin?: string;
  permissionMode?: string;
  allowedTools?: string[];
  maxBudgetUsd?: number;
  extraArgs?: string[];
  // command
  /** Shell command. `{{prompt}}` is replaced by the shell-quoted prompt; without it the prompt goes on stdin. */
  command?: string;
  /** name -> regex on the command's output: how to tell that it used a skill or tool. */
  usedPatterns?: Record<string, string>;
  // fake
  script?: string;
  timeoutSec?: number;
}

export interface Config {
  evalsDir: string;
  dataDir: string;
  /** Default agent (a key of `agents`). */
  agent: string;
  agents: Record<string, AgentConfig>;
  /** Grades `judge` checks. */
  judge: { agent: string; model?: string };
  /** Rewrites skills in `improve`. */
  improver: { agent: string; model?: string };
  /** Each case runs this many times: models vary, so one run proves little. */
  repeats: number;
  concurrency: number;
  /** Significance level for "more than chance" in compare, gate, prune and improve. */
  alpha: number;
  gate: { /** also fail when a subject's pass rate is below this (0–1) */ minRate?: number };
  prune: {
    /** a skill must raise the task pass rate by at least this much to count as useful */ minUplift: number;
    /** ...and it's only a no-op if the agent passes at least this share of tasks without it */ passBar: number;
    usageDays: number;
  };
}

export const DEFAULT_AGENT: AgentConfig = {
  adapter: 'claude-code',
  permissionMode: 'acceptEdits',
  allowedTools: ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash', 'Skill', 'Agent'],
  timeoutSec: 600,
};

export function defaultConfig(): Config {
  return {
    evalsDir: 'evals',
    dataDir: '.evalkeeper',
    agent: 'claude-code',
    agents: { 'claude-code': { ...DEFAULT_AGENT } },
    judge: { agent: 'claude-code' },
    improver: { agent: 'claude-code' },
    repeats: 3,
    concurrency: 2,
    alpha: 0.05,
    gate: {},
    prune: { minUplift: 0.1, passBar: 0.8, usageDays: 30 },
  };
}

export const CONFIG_FILE = 'evalkeeper.config.json';

export function loadConfig(root: string, file?: string): Config {
  const cfg = defaultConfig();
  const path = file ?? join(root, CONFIG_FILE);
  if (!existsSync(path)) {
    if (file) throw new Error(`config file not found: ${file}`);
    return cfg;
  }
  const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<Config>;
  const merged: Config = {
    ...cfg,
    ...raw,
    agents: { ...cfg.agents },
    judge: { ...cfg.judge, ...raw.judge },
    improver: { ...cfg.improver, ...raw.improver },
    gate: { ...cfg.gate, ...raw.gate },
    prune: { ...cfg.prune, ...raw.prune },
  };
  for (const [name, a] of Object.entries(raw.agents ?? {})) {
    merged.agents[name] = a.adapter === 'claude-code' || !a.adapter ? { ...DEFAULT_AGENT, ...a, adapter: 'claude-code' } : { ...a };
  }
  for (const key of [merged.agent, merged.judge.agent, merged.improver.agent]) {
    if (!merged.agents[key]) throw new Error(`${CONFIG_FILE}: agent "${key}" is not defined under "agents"`);
  }
  if (!(merged.repeats >= 1)) throw new Error(`${CONFIG_FILE}: "repeats" must be 1 or more`);
  return merged;
}
