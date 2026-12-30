// Find the skills and subagents a project defines, the way Claude Code lays them out:
//   .claude/skills/<name>/SKILL.md   (a folder, may hold scripts and references)
//   .claude/agents/<name>.md         (one file)
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import type { Subject } from './types.ts';
import { hashPath } from './util.ts';

export interface Frontmatter {
  data: Record<string, string>;
  body: string;
}

/** Minimal YAML frontmatter: `key: value` lines (quotes stripped), plus `>`/`|` folded blocks. Enough for SKILL.md. */
export function parseFrontmatter(text: string): Frontmatter {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return { data: {}, body: text };
  const data: Record<string, string> = {};
  const lines = m[1].split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = lines[i].match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) continue;
    let value = kv[2].trim();
    if (value === '>' || value === '|' || value === '>-' || value === '|-') {
      const block: string[] = [];
      while (i + 1 < lines.length && /^\s+/.test(lines[i + 1])) block.push(lines[++i].trim());
      value = block.join(value.startsWith('>') ? ' ' : '\n');
    }
    data[kv[1]] = value.replace(/^["'](.*)["']$/, '$1');
  }
  return { data, body: m[2] };
}

export function skillsDir(root: string): string {
  return join(root, '.claude', 'skills');
}

export function agentsDir(root: string): string {
  return join(root, '.claude', 'agents');
}

export function discover(root: string): Subject[] {
  const out: Subject[] = [];
  const sd = skillsDir(root);
  if (existsSync(sd)) {
    for (const name of readdirSync(sd).sort()) {
      const dir = join(sd, name);
      const file = join(dir, 'SKILL.md');
      if (!statSync(dir).isDirectory() || !existsSync(file)) continue;
      const fm = parseFrontmatter(readFileSync(file, 'utf8'));
      out.push({ type: 'skill', name: fm.data.name || name, path: relative(root, dir), description: fm.data.description, hash: hashPath(dir) });
    }
  }
  const ad = agentsDir(root);
  if (existsSync(ad)) {
    for (const f of readdirSync(ad).sort()) {
      if (!f.endsWith('.md')) continue;
      const file = join(ad, f);
      const fm = parseFrontmatter(readFileSync(file, 'utf8'));
      out.push({ type: 'subagent', name: fm.data.name || f.replace(/\.md$/, ''), path: relative(root, file), description: fm.data.description, hash: hashPath(file) });
    }
  }
  return out;
}

export function findSubject(root: string, name: string): Subject | undefined {
  return discover(root).find((s) => s.name === name);
}
