// Shared types. Plain TypeScript, run directly by Node's type stripping: no enums, no parameter properties.

export type SubjectType = 'skill' | 'subagent' | 'agent';

/** Something under evaluation: a Claude Code skill, a Claude Code subagent, or a whole agent (any CLI). */
export interface Subject {
  type: SubjectType;
  name: string;
  /** For skills and subagents: the file or folder that defines it, relative to the project root. */
  path?: string;
  description?: string;
  /** sha256 of the defining file(s): ties every result to the exact version tested. */
  hash?: string;
}

export interface Check {
  type: 'contains' | 'not_contains' | 'regex' | 'not_regex' | 'file_exists' | 'file_contains'
    | 'command' | 'judge' | 'max_turns' | 'max_cost' | 'max_duration' | 'used' | 'not_used';
  /** contains / not_contains / file_contains */
  text?: string;
  /** regex / not_regex / file_contains (pattern form) */
  pattern?: string;
  flags?: string;
  /** file_exists / file_contains */
  path?: string;
  /** command: shell command run in the workspace after the agent; exit 0 passes */
  run?: string;
  /** judge: what a good answer does. Graded by the judge model. */
  rubric?: string;
  /** max_turns / max_cost (USD) / max_duration (seconds) */
  value?: number;
  /** used / not_used: which skill or subagent (defaults to the suite's subject) */
  name?: string;
}

export interface EvalCase {
  id: string;
  /** trigger: was the subject used? task: did the result meet the checks? */
  type: 'trigger' | 'task';
  prompt: string;
  /** trigger cases: "used" (should use the subject) or "not_used" (a near miss that should not). */
  expect?: 'used' | 'not_used';
  checks?: Check[];
  /** Files to create in the workspace before the agent starts (path -> content). */
  files?: Record<string, string>;
  /** "empty" (default): only the project's .claude folder. "project": a copy of the git-tracked files. */
  workspace?: 'empty' | 'project';
  tags?: string[];
}

export interface Suite {
  file: string;
  subject: { type: SubjectType; name: string };
  cases: EvalCase[];
  hash: string;
}

/** What one agent run produced, independent of the adapter. */
export interface AgentOutput {
  ok: boolean;
  text: string;
  skillsUsed: string[];
  agentsUsed: string[];
  turns: number;
  costUsd: number;
  durationSec: number;
  error?: string;
  /** Full event log (adapter-specific), kept for debugging. */
  log?: string;
}

export interface CheckResult {
  check: Check;
  pass: boolean;
  detail: string;
}

export interface TrialResult {
  suite: string;
  subject: string;
  subjectType: SubjectType;
  caseId: string;
  caseType: 'trigger' | 'task';
  trial: number;
  /** "with" normally; "without" in an ablation (the subject was removed from the workspace). */
  variant: 'with' | 'without';
  pass: boolean;
  checks: CheckResult[];
  output: Omit<AgentOutput, 'log'>;
}

export interface RunMeta {
  id: string;
  startedAt: string;
  finishedAt?: string;
  agent: string;
  adapter: string;
  model: string;
  repeats: number;
  gitSha: string | null;
  evalkeeperVersion: string;
  agentVersion: string | null;
  /** subject name -> hash of its definition at run time */
  subjects: Record<string, string>;
  /** suite file -> hash: a comparison warns when the questions changed */
  suites: Record<string, string>;
  ablation: boolean;
  label?: string;
  partial?: boolean;
}

export interface SubjectScore {
  subject: string;
  type: SubjectType;
  trials: number;
  passes: number;
  rate: number;
  low: number;
  high: number;
  trigger: { trials: number; passes: number };
  task: { trials: number; passes: number };
  costUsd: number;
  avgTurns: number;
  avgDurationSec: number;
}

export interface RunSummary {
  id: string;
  startedAt: string;
  model: string;
  agent: string;
  gitSha: string | null;
  label?: string;
  overall: { trials: number; passes: number; rate: number; low: number; high: number; costUsd: number };
  subjects: SubjectScore[];
  /** subject -> hash, so history can mark when a skill changed */
  hashes: Record<string, string>;
}
