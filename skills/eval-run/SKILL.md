---
name: eval-run
description: Run this project's evalkeeper evals and explain the results, compare with earlier runs or the baseline, and show the trend over time. Use when the user asks how their skills, subagents or agent are doing, to benchmark a model or agent, or to check a change before merging.
argument-hint: "[subject names] [--repeats n] [--model m]"
allowed-tools: Read, Glob, Grep, Agent, Bash(node *)
---

# Run evals with evalkeeper

The evalkeeper engine runs every eval case several times, each in a fresh isolated Claude Code session, grades it, and computes the scores and statistics. You decide what to run with the user, run it, and explain what it found.

## The engine

`node "${CLAUDE_PLUGIN_ROOT}/src/cli.ts" <command> --root <project>`, called `EK` below. If `${CLAUDE_PLUGIN_ROOT}` is not filled in, it's `${CLAUDE_SKILL_DIR}/../../src/cli.ts`. Needs Node 22.18+. If the project has no `evals/*.eval.json`, follow the eval-setup skill instead.

## Numbers come from the engine

Quote scores, counts, costs and verdicts exactly as the engine prints them. Never add, average or recompute them yourself, and never call a difference real unless the engine says it is more than chance. "Within chance" means it could be luck at this sample size.

## Steps

1. **Size it first:** `EK run [--subject a,b] [--repeats n] [--model m] --dry-run`. Pass on what the user asked for (`$ARGUMENTS`); default to everything at the configured repeats.
2. **Ask before running**, giving the size: "This is N short Claude Code runs on <model> (plus J judge calls). On a subscription they count toward plan limits; with an API key they're billed. Run it?" Offer `--max-cost <usd>` to cap a large run. A yes to one run doesn't cover the next.
3. **Run** `EK run ...` with the same options. It can take minutes: run it in the background if you can, and tell the user it's running.
4. **Report:** show the score table the engine printed, then explain in plain words:
   - which subjects passed and which cases failed, with the engine's reason for each,
   - the 95% range: a wide range means few trials, so a single run proves little.
   For a failure that the reason doesn't explain, hand the trial's log to the eval-analyst agent: logs are in `<project>/.evalkeeper/runs/<run id>/logs/<subject>--<case>--with--<trial>.log` (Claude Code's event stream). Report its explanation as an explanation, not as a measurement.
5. **Compare** when there's something to compare with:
   - `EK compare`: this run against the previous one,
   - `EK compare --baseline`: against the committed baseline, if `evals/baseline.json` exists.
   Show the engine's table and its warnings (a changed suite, a different model, a partial run all make the comparison less meaningful).
6. **Offer next steps**, one at a time, and do each only on a yes:
   - **record** the run in the committed history (`EK run ... --record` next time; a run can't be recorded afterwards),
   - **save it as the baseline** (`EK baseline <run id>`) after a change the user accepts,
   - **eval-improve** for a failing skill, **eval-prune** to check for no-ops,
   - **more repeats** when a result is within chance and matters.

## Over time

- `EK history`: every recorded run, per subject.
- `EK report --out <file>`: a self-contained HTML page with a trend chart per subject. Offer to open it.
- To benchmark agents or models against each other: run the same suites with `--agent <name>` or `--model <m>`, recording each with `--label`, then `EK compare`. When both pass equally, the engine's efficiency line (cost, turns, time per trial) is the difference that's left.

## CI

If the user wants this on every pull request, point them to `docs/CI.md` in the evalkeeper repository: `lint`, `run`, then `gate` (fails only on a regression that is more than chance).
