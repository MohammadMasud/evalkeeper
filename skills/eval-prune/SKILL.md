---
name: eval-prune
description: Find Claude Code skills and subagents that no longer earn their place (no-ops the model handles without them, harmful, broken, or never used) by measuring tasks with and without each one, then archive the ones the user agrees to. Use when the user asks to clean up, prune or audit their skills, or after switching models.
argument-hint: "[--repeats n]"
allowed-tools: Read, Glob, Grep, Bash(node *)
---

# Prune skills with evalkeeper

Skills pile up. Some were written for a weaker model and are now no-ops; some never get picked up; some make results worse. evalkeeper finds them by **ablation**: each task case runs twice per trial, as the project is and with the skill removed. If the agent does just as well without it, the skill only costs context.

## The engine

`node "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" <command> --root <project>`, called `EK` below (else `${CLAUDE_SKILL_DIR}/../../src/cli.ts`). Needs Node 22.18+ and eval suites with task cases; without them, follow eval-setup first.

## Steps

1. **Static check first (free):** `EK lint`. Report stale references, vague descriptions and overlaps.
2. **Real usage (free):** `EK usage`. How often each skill and subagent was actually used in Claude Code sessions in this project over the last 30 days, read from local transcripts on this machine only.
3. **Size the measurement:** `EK prune --dry-run`. Ablation doubles the task runs. Tell the user the number of runs and ask before starting. If a recent ablation run exists (`EK show` lists the latest; ablation runs are labelled `prune`, or the user ran `run --ablation`), offer `EK prune --from <run id>` instead, which runs nothing.
4. **Run** `EK prune` (or `--from`). It prints a verdict per subject.
5. **Explain each verdict** with the engine's evidence, quoting its numbers:

| Verdict | Meaning | Suggest |
|---|---|---|
| harmful | tasks pass more often without it, by more than chance | prune |
| no-op | the agent already passes without it, and it adds little | prune |
| failing | tasks fail with and without it | fix it first (eval-improve); it may be worth it once it works |
| dead | helps when present, but never picked up | fix its description (eval-improve) |
| untested | no task cases | write task cases (eval-setup) |
| keep | measurably helps | keep |

   Add context the numbers can't give: a no-op skill with heavy real usage may hold a rule that matters in cases the suite doesn't cover; a "keep" marked within chance needs more repeats before anyone relies on it. Read the skill before calling it a no-op: if its task cases don't test what it adds, the verdict says more about the cases than the skill. Say so, and suggest better cases instead.
6. **Ask per subject** before changing anything: "Archive python-hello? It moves to `.claude/archive/`, where Claude Code doesn't load it; `restore` brings it back." Then archive only the ones the user names:
   - for all PRUNE verdicts at once: `EK prune --from <run id> --apply`,
   - for some of them: move each folder yourself to `.claude/archive/skills/<name>` (subagents: `.claude/archive/agents/<file>.md`).
   Never delete a skill. Suggest committing the move as its own change so the team sees it in review.
7. Undo: `EK restore <name>`.

Run this again after every model upgrade: what was essential for the old model can be a no-op for the new one.
