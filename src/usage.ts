// Real-world usage: how often skills and subagents were actually used in Claude Code sessions in this project.
// Claude Code keeps session transcripts as JSONL under ~/.claude/projects/<folder>/<session>.jsonl.
// We count `Skill` tool calls, `Agent`/`Task` calls by subagent_type, and typed /slash invocations,
// for sessions whose working directory is this project (or inside it). Nothing leaves the machine.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';

export interface UsageStat {
  name: string;
  kind: 'skill' | 'subagent';
  uses: number;
  sessions: number;
  lastUsed: string | null;
}

export interface UsageReport {
  days: number;
  sessionsScanned: number;
  stats: UsageStat[];
}

export function transcriptsRoot(): string {
  return process.env.EVALKEEPER_TRANSCRIPTS ?? join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'projects');
}

/** Count uses in transcript lines. Exported for tests. */
export function countUsage(lines: Iterable<string>, projectRoot: string, sinceMs: number, acc: Map<string, UsageStat & { sessionSet: Set<string> }>): boolean {
  const root = resolve(projectRoot);
  let inProject = false;
  for (const line of lines) {
    if (!line.startsWith('{')) continue;
    let ev: Record<string, any>;
    try { ev = JSON.parse(line); } catch { continue; }
    if (typeof ev.cwd === 'string') {
      const cwd = resolve(ev.cwd);
      if (cwd !== root && !cwd.startsWith(root + sep)) continue;
    } else continue;
    const ts = ev.timestamp ? Date.parse(ev.timestamp) : NaN;
    if (!Number.isNaN(ts) && ts < sinceMs) continue;
    inProject = true;
    const bump = (name: string, kind: UsageStat['kind']) => {
      const key = `${kind}:${name}`;
      const s = acc.get(key) ?? { name, kind, uses: 0, sessions: 0, lastUsed: null, sessionSet: new Set<string>() };
      s.uses++;
      if (ev.sessionId) s.sessionSet.add(ev.sessionId);
      s.sessions = s.sessionSet.size;
      if (ev.timestamp && (!s.lastUsed || ev.timestamp > s.lastUsed)) s.lastUsed = ev.timestamp;
      acc.set(key, s);
    };
    if (ev.type === 'assistant') {
      for (const b of ev.message?.content ?? []) {
        if (b?.type !== 'tool_use') continue;
        if (b.name === 'Skill' && b.input?.skill) bump(String(b.input.skill).split(':').pop()!, 'skill');
        if ((b.name === 'Agent' || b.name === 'Task') && b.input?.subagent_type) bump(String(b.input.subagent_type), 'subagent');
      }
    }
    if (ev.type === 'user') {
      const content = typeof ev.message?.content === 'string' ? ev.message.content : (ev.message?.content ?? []).map((b: any) => b?.text ?? '').join('');
      const m = content.match(/<command-name>\/?([\w:-]+)<\/command-name>/);
      if (m) bump(m[1].split(':').pop()!, 'skill');
    }
  }
  return inProject;
}

export function scanUsage(projectRoot: string, days: number, dir = transcriptsRoot()): UsageReport {
  const since = Date.now() - days * 86400000;
  const acc = new Map<string, UsageStat & { sessionSet: Set<string> }>();
  let sessionsScanned = 0;
  if (existsSync(dir)) {
    for (const proj of readdirSync(dir)) {
      const pdir = join(dir, proj);
      if (!statSync(pdir).isDirectory()) continue;
      for (const f of readdirSync(pdir)) {
        if (!f.endsWith('.jsonl')) continue;
        const file = join(pdir, f);
        if (statSync(file).mtimeMs < since) continue;
        if (countUsage(readFileSync(file, 'utf8').split('\n'), projectRoot, since, acc)) sessionsScanned++;
      }
    }
  }
  const stats = [...acc.values()].map(({ sessionSet: _s, ...rest }) => rest).sort((a, b) => b.uses - a.uses);
  return { days, sessionsScanned, stats };
}
