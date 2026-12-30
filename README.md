# evalkeeper

**Evaluate, benchmark, improve and prune the agents and skills in any project.**

Teams pile up Claude Code skills, subagents and prompts, and nobody knows which ones still work, which ones the agent ever uses, or which became pointless when the model got better. evalkeeper answers that with numbers:

- **Evaluate:** does the agent pick each skill up when it should (and leave it alone when it shouldn't)? Does the result meet your checks?
- **Benchmark over time:** every run is tied to the exact skill versions, model and commit, recorded in git, and compared with statistics that say what is real and what is luck.
- **Improve continuously:** propose a better version of a failing skill, test it, and keep it only if it measurably wins (with held-out cases against overfitting).
- **Prune (the no-op test):** run every task with and without each skill. If the agent does just as well without it, the skill is a no-op: it only costs context. Archive it.

It works with **Claude Code** skills and subagents out of the box, and with **any CLI agent** (Codex, Gemini CLI, Aider, your own) through a command adapter. No dependencies: just Node 24.

## Two ways to use it

| | **Claude Code plugin** | **Command-line tool** |
|---|---|---|
| You work | inside Claude Code, in plain words: `/evalkeeper:eval-setup`, `/evalkeeper:eval-run`... | in a terminal or CI: `evalkeeper run`, `evalkeeper gate`... |
| Claude does | writes eval cases with you, explains failures, writes improved skills with you, reviews pruning suggestions, asks before every run | nothing: you write cases, read results and decide |
| Measuring | the same engine: isolated runs, ablation, statistics | the same engine |
| Best for | setting up, investigating, improving | CI gates, scheduled benchmarks, scripting, non-Claude agents |

Both read and write the same `evals/` files, so a team can set up and improve with the plugin and gate pull requests with the CLI.

### The plugin

```
/plugin install evalkeeper --marketplace MohammadMasud/evalkeeper
```

(On older Claude Code: `/plugin marketplace add MohammadMasud/evalkeeper`, then `/plugin install evalkeeper@evalkeeper`.) Needs Node 22.18 or later on the machine.

| Skill | What Claude does |
|---|---|
| `/evalkeeper:eval-setup [name]` | reads your skills, works out what each one adds, writes `evals/<name>.eval.json` with you, validates it, and offers a first run |
| `/evalkeeper:eval-run [names]` | sizes the run, asks, runs it, explains the scores and failures, compares with the last run or the baseline |
| `/evalkeeper:eval-prune` | lint, real usage, then the with/without measurement; explains each verdict and archives only what you agree to |
| `/evalkeeper:eval-improve <name>` | finds why a skill fails (with the `eval-analyst` subagent reading the run logs), writes a better version with you, has the engine measure it, and applies it only if it wins |

Claude also picks these skills up when you ask in plain words, such as "are my skills still pulling their weight?". Numbers always come from the engine: the skills tell Claude never to compute or round scores itself.

## Proof: a real run

On [`examples/demo-project`](examples/demo-project/) (two skills, a subagent, and a coding-agent benchmark), with Claude Code on Haiku, every case 3 times, each task case also run with the skill removed:

```
$ evalkeeper prune --from latest

subject        action  verdict  with  without  uplift   trigger  false trig.
python-hello   PRUNE   no-op    100%  100%     +0 pts   100%     0%
release-notes  KEEP    keep     100%  17%      +83 pts  100%     0%
todo-finder    KEEP    keep     100%  33%      +67 pts  100%     0%

python-hello: the agent does as well without it (100% without, 100% with)
release-notes: raises the task pass rate from 17% to 100%
todo-finder: raises the task pass rate from 33% to 100% (within chance: add repeats to confirm)
```

- `python-hello` tells the model to write `print("Hello, world!")`. It does that anyway, so the skill is a **no-op**: prune it.
- `release-notes` encodes a team's changelog format. Without it, the model wrote its own format and failed the checks 5 times out of 6. With it: 6 of 6. **Keep**, and the difference is more than chance.
- `todo-finder` makes the output `path:line: text`. It helps too, but 3 trials each way can't rule out luck yet, and evalkeeper says so.

Benchmarking the agent itself on two small coding tasks, Haiku against Sonnet: both passed 4 of 4, and `compare` shows the trade-off that's left, `$0.0036 per trial, 13s → $0.05 per trial, 11s`. The recorded history and an HTML report from these runs are in [`examples/demo-project/evals/history.jsonl`](examples/demo-project/evals/history.jsonl) and [`docs/demo-report.html`](docs/demo-report.html).

## Quick start (command line)

```sh
git clone https://github.com/MohammadMasud/evalkeeper && cd evalkeeper && npm link   # puts `evalkeeper` on your PATH
cd /path/to/your/project
evalkeeper init                # config, evals/ folder, a starter suite per skill and subagent
evalkeeper draft my-skill      # optional: the model drafts cases for a skill; review them
evalkeeper run --record        # run every case 3 times, record the result in evals/history.jsonl
evalkeeper baseline            # save it as the reference CI compares against
```

Needs [Claude Code](https://code.claude.com) installed and signed in (`claude`), or another agent configured as a `command`. Without `npm link`: `node /path/to/evalkeeper/src/cli.ts <command>`.

Try it on the included demo first:

```sh
cd examples/demo-project
evalkeeper lint
evalkeeper run --subject python-hello --repeats 1
```

## An eval suite

One JSON file per skill, subagent or agent, in `evals/`:

```json
{
  "subject": { "type": "skill", "name": "release-notes" },
  "cases": [
    { "id": "asks-for-notes", "type": "trigger", "expect": "used",
      "prompt": "Write the release notes for 2.4.0: added CSV export (ENG-101)" },
    { "id": "semver-question", "type": "trigger", "expect": "not_used",
      "prompt": "What's the difference between a minor and a patch release?" },
    { "id": "format", "type": "task",
      "prompt": "Write release notes for 2.4.0 into CHANGELOG.md: added CSV export (ENG-101)",
      "checks": [
        { "type": "file_contains", "path": "CHANGELOG.md", "pattern": "^## \\[2\\.4\\.0\\]", "flags": "m" },
        { "type": "judge", "rubric": "Lists only the given change, with its ticket ID." }
      ] }
  ]
}
```

- **Trigger cases** check whether the agent uses the skill, and whether it stays away on near misses.
- **Task cases** check the result: text, files, a shell command (run the tests), a judge model's rubric, turns, cost or time.

Each case runs in a fresh temporary git repo, `repeats` times (models vary; one run proves little). Full reference: [docs/WRITING-EVALS.md](docs/WRITING-EVALS.md).

## Commands

| | |
|---|---|
| `init` | config, `evals/`, starter suites |
| `list` | skills, subagents and agents, with eval coverage and latest score |
| `lint` | no model: missing or vague descriptions, references to files that no longer exist, overlapping skills, missing evals, suites for deleted skills |
| `draft <name>` | the model drafts an eval suite for a skill |
| `run` | run suites. `--subject`, `--case`, `--tag`, `--repeats`, `--agent`, `--model`, `--ablation`, `--max-cost`, `--record`, `--label`, `--dry-run` |
| `show [run]` | a run's scores, 95% ranges and failures |
| `compare [a] [b]` | two runs (default: the last two), or `--baseline`; says what is more than chance |
| `baseline [run]` | save the committed reference (`evals/baseline.json`) |
| `gate [run]` | exit 1 on a regression against the baseline that is more than chance (CI) |
| `history` / `report` | the trend from `evals/history.jsonl`; `report` writes a self-contained HTML page with charts |
| `usage` | how often each skill and subagent was really used in Claude Code sessions in this project |
| `prune` | ablation run, then KEEP / FIX / PRUNE / WRITE EVALS per skill. `--apply` archives (reversible with `restore`) |
| `improve <name>` | propose, test and keep a better version only if it wins. `--rounds`, `--apply`, `--candidate <file>` to test your own version |

Every command takes `--root <dir>`, `--config <file>` and `--json`.

## The loop

```
            ┌──────────── run --record ◀─────────────┐
            ▼                                         │
 compare / gate ──▶ improve (failing skills) ──▶ review & commit
            │
            └──▶ prune (no-op / harmful / dead) ──▶ review & commit
```

- **On every PR that touches `.claude/`:** `lint`, `run`, `gate`.
- **Weekly, and whenever you switch models:** `run --ablation --record`, then `prune --from latest`, plus `report`.
- **When a skill fails:** `improve <name>`, review the diff, commit, then `run --record`.

Ready-made GitHub Actions workflows: [examples/ci/](examples/ci/), explained in [docs/CI.md](docs/CI.md).

## Pruning: the no-op test

| Verdict | Meaning | Action |
|---|---|---|
| harmful | tasks pass more often *without* it, by more than chance | PRUNE |
| no-op | the agent passes ≥ 80% without it, and it adds < 10 points | PRUNE |
| failing | tasks fail with and without it | FIX first |
| dead | helps when present, but never picked up | FIX the description |
| untested | no task cases | WRITE EVALS |
| keep | measurably helps | KEEP |

Shown alongside: real usage over the last 30 days and lint findings. Details and reasoning: [docs/METHOD.md](docs/METHOD.md).

## Any agent

```json
{
  "agent": "claude-code",
  "agents": {
    "claude-code": { "adapter": "claude-code", "model": "sonnet" },
    "claude-haiku": { "adapter": "claude-code", "model": "haiku" },
    "codex": { "adapter": "command", "command": "codex exec --full-auto {{prompt}}" }
  },
  "judge": { "agent": "claude-code", "model": "haiku" },
  "repeats": 3
}
```

Run the same suites on another agent or model with `--agent` / `--model`, record each, and `compare`. A suite with `"subject": {"type": "agent", ...}` benchmarks a whole agent on coding tasks rather than one skill.

## Safety

- Trials run in temporary folders on the machine running evalkeeper, with the agent permissions in the config (default: file edits plus Bash). That's the trust you give Claude Code day to day. For suites you didn't write, run evalkeeper in a container or CI runner.
- `prune` and `improve` change nothing without `--apply`, and archive rather than delete.
- Eval runs don't save Claude Code sessions, use only the project's settings, and skip MCP servers.

## Status and limits

Early. 33 automated tests (with a scripted fake agent, no model) cover every command, the statistics, the adapters, the pruning and improvement logic, and the plugin (its manifest, and that every command and flag its skills use exists in the engine). The plugin was also run for real in Claude Code: it sized a run, asked first, ran it and explained the results. The results at the top come from real Claude Code runs. Known limits, and every assumption made: [docs/ASSUMPTIONS.md](docs/ASSUMPTIONS.md).

## License

MIT
