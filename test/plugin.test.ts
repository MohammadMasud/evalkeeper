// The Claude Code plugin (skills/, agents/, .claude-plugin/) drives the same engine as the CLI.
// These tests keep the two in step: every command and flag a skill tells Claude to use must exist.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseFrontmatter } from '../src/discover.ts';
import { makeProject, tmp, write } from './helpers.ts';

const ROOT = join(import.meta.dirname, '..');
const CLI = join(ROOT, 'src', 'cli.ts');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const skills = readdirSync(join(ROOT, 'skills')).filter((d) => existsSync(join(ROOT, 'skills', d, 'SKILL.md')));

test('plugin: manifest and marketplace are valid and agree with package.json', () => {
  const pkg = JSON.parse(read('package.json'));
  const plugin = JSON.parse(read('.claude-plugin/plugin.json'));
  const market = JSON.parse(read('.claude-plugin/marketplace.json'));
  assert.equal(plugin.name, 'evalkeeper');
  assert.equal(plugin.version, pkg.version, 'plugin.json and package.json versions match');
  assert.ok(plugin.description.length > 20);
  assert.equal(market.plugins.length, 1);
  assert.equal(market.plugins[0].name, plugin.name);
  assert.equal(market.plugins[0].source, './', 'the repository root is the plugin, so the engine ships with it');
  assert.match(read('src/util.ts'), new RegExp(`VERSION = '${pkg.version}'`));
});

test('plugin: four skills and the analyst agent, well-formed', () => {
  assert.deepEqual(skills.sort(), ['eval-improve', 'eval-prune', 'eval-run', 'eval-setup']);
  for (const s of skills) {
    const fm = parseFrontmatter(read(`skills/${s}/SKILL.md`));
    assert.equal(fm.data.name, s, `${s}: name matches its folder`);
    assert.ok(fm.data.description && fm.data.description.length >= 80 && fm.data.description.length <= 1024, `${s}: description length`);
    assert.match(fm.body, /\$\{CLAUDE_PLUGIN_ROOT\}\/src\/cli\.ts/, `${s}: points at the engine`);
    assert.match(fm.body, /CLAUDE_SKILL_DIR\}\/\.\.\/\.\.\/src\/cli\.ts/, `${s}: has a fallback path`);
    assert.match(fm.data['allowed-tools'] ?? '', /Bash\(node \*\)/, `${s}: may run the engine`);
  }
  const agent = parseFrontmatter(read('agents/eval-analyst.md'));
  assert.equal(agent.data.name, 'eval-analyst');
  assert.ok(!/Bash|Write|Edit/.test(agent.data.tools), 'the analyst only reads');
});

test('plugin: skills that spend usage ask first and size the run with --dry-run', () => {
  for (const s of ['eval-run', 'eval-prune', 'eval-improve', 'eval-setup']) {
    const body = read(`skills/${s}/SKILL.md`);
    assert.match(body, /--dry-run/, `${s} sizes runs`);
    assert.match(body, /\bask\b/i, `${s} asks before running`);
  }
  assert.match(read('skills/eval-prune/SKILL.md'), /Never delete a skill/);
  assert.match(read('skills/eval-improve/SKILL.md'), /holdout/);
});

test('plugin: every engine command and flag the skills mention exists in the CLI', () => {
  const help = spawnSync(process.execPath, [CLI, 'help'], { encoding: 'utf8' }).stdout;
  const cli = read('src/cli.ts');
  for (const s of skills) {
    const body = read(`skills/${s}/SKILL.md`);
    for (const m of body.matchAll(/`EK ([a-z]+)([^`]*)`/g)) {
      assert.ok(new RegExp(`^  ${m[1]}\\b`, 'm').test(help), `${s}: command "${m[1]}" is in the CLI help`);
      for (const f of m[2].matchAll(/--([a-z-]+)/g)) assert.ok(cli.includes(`'${f[1]}'`) || cli.includes(` ${f[1]}: {`), `${s}: flag --${f[1]} exists`);
    }
  }
});

test('cli: --dry-run sizes a run without running anything', () => {
  const { root, script } = makeProject({ repeats: 3 });
  write(root, { 'evalkeeper.config.json': JSON.stringify({ agent: 'fake', agents: { fake: { adapter: 'fake' } }, judge: { agent: 'fake' }, improver: { agent: 'fake' } }) });
  const cli = (...args: string[]) => spawnSync(process.execPath, [CLI, '--root', root, ...args], { encoding: 'utf8', env: { ...process.env, EVALKEEPER_FAKE_SCRIPT: script } });
  assert.match(cli('run', '--dry-run').stdout, /would run 24 agent run\(s\): 3 suite\(s\), 8 case\(s\), 3 repeat\(s\)/);
  assert.match(cli('prune', '--dry-run').stdout, /would run 36 agent run\(s\).*without their subject/);
  assert.ok(!existsSync(join(root, '.evalkeeper')), 'nothing ran');
});

test('cli: improve --candidate measures a candidate the user (or Claude) wrote', () => {
  const { root, script } = makeProject({ repeats: 4 });
  write(root, { 'evalkeeper.config.json': JSON.stringify({ agent: 'fake', agents: { fake: { adapter: 'fake' } }, judge: { agent: 'fake' }, improver: { agent: 'fake' }, repeats: 4 }) });
  const sc = JSON.parse(readFileSync(script, 'utf8'));
  sc.rules = sc.rules.map((r: { needs?: string }) => (r.needs === '.claude/skills/release-notes' ? { ...r, needs: '.claude/skills/release-notes/SKILL.md#changelog entries' } : r));
  writeFileSync(script, JSON.stringify(sc));
  const cli = (...args: string[]) => spawnSync(process.execPath, [CLI, '--root', root, ...args], { encoding: 'utf8', env: { ...process.env, EVALKEEPER_FAKE_SCRIPT: script } });
  const good = join(tmp(), 'SKILL.md');
  writeFileSync(good, '---\nname: release-notes\ndescription: Use for release notes and changelog entries.\n---\nBody.\n');
  const r = cli('improve', 'release-notes', '--candidate', good, '--apply');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /candidate: ACCEPT/);
  assert.match(readFileSync(join(root, '.claude/skills/release-notes/SKILL.md'), 'utf8'), /changelog entries/);
  const bad = join(tmp(), 'SKILL.md');
  writeFileSync(bad, '---\nname: release-notes\ndescription: Something else.\n---\n');
  const r2 = cli('improve', 'release-notes', '--candidate', bad, '--apply');
  assert.match(r2.stdout, /candidate: REJECT/);
  assert.match(readFileSync(join(root, '.claude/skills/release-notes/SKILL.md'), 'utf8'), /changelog entries/, 'a rejected candidate is not applied');
  assert.match(cli('improve', 'release-notes', '--candidate', '/nope').stderr, /no candidate/);
});
