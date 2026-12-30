// Every trial runs in a fresh temporary folder, so trials can't affect each other or the project.
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import type { EvalCase, Subject } from './types.ts';

export interface WorkspaceOptions {
  root: string;
  evalCase: EvalCase;
  /** Remove this subject from the copy (ablation: "how does the agent do without it?"). */
  without?: Subject;
  /** Replace a subject's definition with another file or folder (improve: test a candidate). */
  overlay?: { subject: Subject; from: string };
}

const SKIP = new Set(['.git', 'node_modules', '.evalkeeper', 'target', 'dist', 'build', '.venv', '__pycache__']);

function inside(base: string, rel: string): string {
  const p = resolve(base, rel);
  if (p !== base && !p.startsWith(base + sep)) throw new Error(`path escapes the workspace: ${rel}`);
  return p;
}

function trackedFiles(root: string): string[] | null {
  const r = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? r.stdout.split('\0').filter(Boolean) : null;
}

export function createWorkspace(opts: WorkspaceOptions): string {
  const dir = mkdtempSync(join(tmpdir(), 'evalkeeper-'));
  const { root, evalCase } = opts;
  if (evalCase.workspace === 'project') {
    const files = trackedFiles(root);
    if (files) {
      for (const f of files) {
        if (f.split('/').some((part) => SKIP.has(part))) continue;
        const src = join(root, f);
        if (!existsSync(src)) continue;
        mkdirSync(dirname(join(dir, f)), { recursive: true });
        cpSync(src, join(dir, f));
      }
    } else {
      cpSync(root, dir, { recursive: true, filter: (src) => !src.slice(root.length).split(sep).some((part) => SKIP.has(part)) });
    }
  }
  // The agent's configuration always comes along: skills, subagents, project instructions.
  if (existsSync(join(root, '.claude'))) cpSync(join(root, '.claude'), join(dir, '.claude'), { recursive: true, force: true });
  for (const f of ['CLAUDE.md', 'AGENTS.md']) if (existsSync(join(root, f))) cpSync(join(root, f), join(dir, f));
  // Never hand the agent its own answer key.
  rmSync(join(dir, '.claude', 'settings.local.json'), { force: true });

  if (opts.without?.path) rmSync(inside(dir, opts.without.path), { recursive: true, force: true });
  if (opts.overlay?.subject.path) {
    const target = inside(dir, opts.overlay.subject.path);
    rmSync(target, { recursive: true, force: true });
    mkdirSync(dirname(target), { recursive: true });
    cpSync(opts.overlay.from, target, { recursive: true });
  }
  for (const [rel, content] of Object.entries(evalCase.files ?? {})) {
    const p = inside(dir, rel);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, content);
  }
  // A git repo with one commit: many agents expect one, and `git diff` then shows exactly what the agent changed.
  const git = (...args: string[]) => spawnSync('git', ['-c', 'user.name=evalkeeper', '-c', 'user.email=evalkeeper@localhost', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' });
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '--allow-empty', '-m', 'evalkeeper workspace');
  return dir;
}

export function removeWorkspace(dir: string): void {
  if (dir.startsWith(tmpdir()) && dir.includes('evalkeeper-')) rmSync(dir, { recursive: true, force: true });
}
