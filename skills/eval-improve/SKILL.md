---
name: eval-improve
description: Improve a Claude Code skill or subagent that fails its evals - work out why from the failed runs, write a better version with the user, and keep it only if evalkeeper measures it as better. Use when the user asks to fix, improve or tune a skill, or when eval-run or eval-prune shows one failing, never picked up, or over-triggering.
argument-hint: "<skill or subagent name>"
allowed-tools: Read, Write, Edit, Glob, Grep, Agent, Bash(node *)
---

# Improve a skill with evalkeeper

A guarded loop: understand the failures → write a candidate → measure it against the current version → keep it only if it wins by more than chance and the held-out cases don't get worse.

## The engine

`node "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" <command> --root <project>`, called `EK` below (else `${CLAUDE_SKILL_DIR}/../../src/cli.ts`). Needs Node 22.18+ and an eval suite for the subject (else follow eval-setup).

## Steps

1. **Get the current picture:** the latest run of this subject (`EK show`), or size and run one (`EK run --subject <name> --dry-run`, ask, then run). Note the run id: it's the "before".
2. **Understand the failures.** For each failing case, read the engine's reason. For anything it doesn't explain, give the trial log to the eval-analyst agent (`<project>/.evalkeeper/runs/<run id>/logs/<subject>--<case>--with--<trial>.log`).
   **Don't look at cases tagged `holdout`:** they exist to check that a fix generalises. Skip them in the suite file and in the logs.
3. **Decide what kind of fix it is:**
   - **trigger failures** (not used when it should be, or used on near misses): the frontmatter `description` is the only thing the agent reads before deciding. Say plainly what the skill does and when to use it, and when not.
   - **task failures**: the body. Make the instruction that was missed clearer, add the missing step, remove what distracts.
   - **neither**: the case may test the wrong thing. Say so and suggest changing the case (eval-setup) rather than the skill.
4. **Write the candidate** with the user. Write it to `<project>/.evalkeeper/candidates/<name>/SKILL.md` (a subagent: `<name>.md`), never over the real file. Fix causes in general terms: don't quote or special-case the eval prompts. Keep the same `name`. Show the user the diff against the current file before testing it.
5. **Size and measure:** the candidate run is the suite once more (`EK run --subject <name> --dry-run` gives the size). Ask, then:
   `EK improve <name> --from <before run id> --candidate <path to the candidate file>`
   The engine prints ACCEPT, PROMISING or REJECT with the numbers, and the holdout result.
6. **Act on the verdict:**
   - **ACCEPT**: offer to apply it: copy the candidate over the real file. The user reviews the diff and commits it. Then suggest a recorded run (`EK run --subject <name> --record`) so the history shows the change.
   - **PROMISING**: better, but within chance. Offer a run with more `--repeats` before deciding.
   - **REJECT**: don't apply it. Explain what the numbers say (no better, worse, or the holdout dropped, which means it fitted the visible cases rather than the job) and offer another attempt.

Alternatively the engine can propose a candidate itself with its configured improver model: `EK improve <name>` (add `--rounds n` to keep climbing). Prefer writing the candidate with the user: you have the context and they know the intent.
