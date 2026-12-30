# Method

How evalkeeper decides what is better, what is a no-op, and what is luck.

## Scores

Each case runs `repeats` times, each time in a fresh workspace. A trial passes when every check passes and the agent didn't error. A subject's score is its share of passing trials, with a **95% Wilson interval** (reliable at small sample sizes, unlike the textbook ±2σ). The interval is printed everywhere a score is, so a 100% from 3 trials (range 44%–100%) isn't mistaken for a 100% from 30.

## Comparisons: "more than chance"

Two pass rates are compared with **Fisher's exact test** (exact for small samples, no normal approximation). A difference counts as **better** or **worse** only if p < `alpha` (default 0.05); otherwise it's reported as **within chance**. This applies to:

- `compare`: two runs, or a run against the baseline,
- `gate`: fails only on regressions that are more than chance,
- `prune`: with vs without a skill,
- `improve`: candidate vs current version.

Only cases present in both runs are compared. `compare` warns when a suite file changed between runs (the questions differ), when the model or agent differs, and when a run is partial.

Every run records the **hash** of each skill's definition (the whole skill folder), the suite hashes, the model, the agent's version and the git commit. That's what lets you say "the score dropped *because* the skill changed" rather than guess.

## Pruning and the no-op test

Skills accumulate. Some were written for a weaker model and now only cost context; some never get picked up; some quietly make things worse. evalkeeper finds them by **ablation**: every task case runs twice per trial, once as the project is and once with the subject removed from the workspace. The difference is what the subject is worth.

| Verdict | Rule (first match wins) | Action |
|---|---|---|
| **harmful** | tasks pass more often *without* it, by more than chance | PRUNE |
| **no-op** | it adds less than `prune.minUplift` (default 10 points) *and* the agent already passes ≥ `prune.passBar` (80%) without it | PRUNE |
| **failing** | it adds less than `minUplift`, but tasks fail with *and* without it | FIX: it may be worth it once it works |
| **dead** | it helps when present, but is never picked up on prompts that should use it | FIX the description |
| **untested** | no task cases (or no ablation data) | WRITE EVALS |
| **keep** | measurably helps | KEEP |

The `failing` row matters: a broken skill also shows "no difference with or without", but removing it would throw away something that may be valuable once fixed. Only a skill the agent doesn't *need* is a no-op.

`prune` shows two more signals beside each verdict:

- **Real usage** (`evalkeeper usage`): how often the skill or subagent was actually used in Claude Code sessions in this project over the last `prune.usageDays` days, read from Claude Code's local session transcripts (`~/.claude/projects/`). evalkeeper's own runs don't save sessions, so they never count. Nothing leaves your machine.
- **Lint findings**: stale references to files that no longer exist, a missing or vague description, overlap with another skill's description.

`prune --apply` moves PRUNE subjects to `.claude/archive/`, where Claude Code doesn't load them; `restore <name>` brings one back. Commit the move like any change, so the team sees it in review.

Run `prune` on a schedule (and whenever you change models): a skill that was essential for last year's model can be a no-op for this year's.

## Continuous improvement

`improve <name>` is a guarded hill-climb:

1. Measure the current definition (or reuse a run with `--from`).
2. Give the **improver** model the current file and the failures, but only from cases **not** tagged `holdout`.
3. It writes a full candidate file. The candidate goes to `.evalkeeper/candidates/`, never straight into your project, and is rejected if it renames the skill.
4. Run the suite with the candidate swapped in, and compare:
   - **accept**: better by more than chance, and the holdout cases didn't get worse,
   - **promising**: better but within chance: run again with more `--repeats`,
   - **reject**: otherwise, including any drop on the holdout cases (a sign it learned the visible cases rather than the job).
5. `--apply` copies an accepted candidate into the project; you review the diff and commit it. `--rounds n` keeps climbing from the best accepted candidate.

The loop, in practice:

```
            ┌──────────── run --record ◀─────────────┐
            ▼                                         │
 compare / gate ──▶ improve (failing skills) ──▶ review & commit
            │
            └──▶ prune (no-op / harmful / dead) ──▶ review & commit
```

## What this doesn't do

- **It measures your cases, not the world.** A skill can pass every case and still fail on requests nobody wrote down. Add a case each time a skill misbehaves for real.
- **The judge is a model.** Judge checks inherit its mistakes. Prefer deterministic checks; spot-check judge verdicts in `show`.
- **Skills outside the project still load.** Claude Code also loads your personal and plugin skills. They can compete with the project's skills in trigger cases. Ablation removes only the project's copy, so a same-named personal skill would mask it.
- **Cost figures for Claude Code are its own estimates at API prices.** On a subscription, runs count toward plan limits instead of being billed.
