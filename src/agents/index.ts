import type { AgentConfig } from '../config.ts';
import type { AgentOutput } from '../types.ts';
import { claudeCode } from './claude-code.ts';
import { command } from './command.ts';
import { fake } from './fake.ts';

export interface RunOptions {
  timeoutSec?: number;
  /** Override the configured model (the judge and improver use this). */
  model?: string;
  /** Text-only answer, no tools (the judge and improver use this). */
  noTools?: boolean;
}

export interface AgentAdapter {
  adapter: string;
  model: string;
  version(): Promise<string | null>;
  run(prompt: string, workspace: string, opts?: RunOptions): Promise<AgentOutput>;
}

export function makeAgent(name: string, cfg: AgentConfig): AgentAdapter {
  if (cfg.adapter === 'claude-code') return claudeCode(cfg);
  if (cfg.adapter === 'command') return command(name, cfg);
  if (cfg.adapter === 'fake') return fake(cfg);
  throw new Error(`agent "${name}": unknown adapter "${(cfg as AgentConfig).adapter}"`);
}

export function emptyOutput(error: string): AgentOutput {
  return { ok: false, text: '', skillsUsed: [], agentsUsed: [], turns: 0, costUsd: 0, durationSec: 0, error };
}
