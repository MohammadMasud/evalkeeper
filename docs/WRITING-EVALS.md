# Writing evals

One file per skill, subagent or agent, in `evals/<name>.eval.json`. Start from `evalkeeper init` (templates) or `evalkeeper draft <name>` (the model drafts cases you then review).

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

`subject.type` is `skill` (`.claude/skills/<name>/SKILL.md`), `subagent` (`.claude/agents/<name>.md`) or `agent` (a whole agent, defined under `agents` in the config; see [any agent](#benchmarking-a-whole-agent)).

## Two kinds of case

**Trigger cases** test whether the agent picks the skill up. The agent decides that from the skill's `description` alone, so this is where most skills quietly fail.

- `"expect": "used"`: a realistic request that should use it. Vary the wording: the way people actually ask, not the skill's own vocabulary.
- `"expect": "not_used"`: a near miss on the same topic that should not use it. Without these, a skill that grabs everything looks perfect.

**Task cases** test whether the result is right, with checks. They are also what pruning uses: each one runs with and without the skill, and the difference is the skill's value. A skill with no task cases can't be shown to be worth keeping.

Write task checks for what the skill **specifically adds** (the team's format, the convention, the right command), not for things any model does anyway. Otherwise every skill looks like a no-op.

## Checks

| Type | Fields | Passes when |
|---|---|---|
| `contains` / `not_contains` | `text` | the final answer contains (or doesn't contain) the text |
| `regex` / `not_regex` | `pattern`, `flags` | the answer matches (or doesn't) |
| `file_exists` | `path` | the agent created the file in its workspace |
| `file_contains` | `path`, `text` or `pattern` (+`flags`) | the file contains it |
| `command` | `run` | the shell command exits 0 in the workspace (run tests, a linter, `git diff --quiet -- file`) |
| `judge` | `rubric` | the judge model says the rubric is met, given the task, answer and the diff of changed files |
| `used` / `not_used` | `name` (optional) | that skill or subagent was (not) used; defaults to the suite's subject |
| `max_turns` / `max_cost` / `max_duration` | `value` | efficiency stays under the limit (cost in USD, duration in seconds) |

Prefer deterministic checks. Use a `judge` only for what a pattern can't check, and write rubrics a stranger could grade: concrete, all-or-nothing.

## Case options

| Field | |
|---|---|
| `files` | `{ "path": "content" }` created in the workspace before the agent starts: the code or data the task is about |
| `workspace` | `"empty"` (default: only the project's `.claude/`, `CLAUDE.md`, `AGENTS.md` and the case's `files`) or `"project"` (a copy of the repo's git-tracked files) |
| `tags` | free labels, filter with `run --tag`. `"holdout"` is special: [improve](METHOD.md#continuous-improvement) never shows these cases to the model that rewrites the skill |

Every trial runs in a fresh temporary git repo, so `git diff` in a `command` check shows exactly what the agent changed.

## How many cases, how many repeats

Models are not deterministic. One run of one case says little. Rough guide:

- 3–5 trigger cases that should use it, 2–3 near misses, 2–4 task cases per skill.
- `repeats: 3` for day-to-day runs; 5–10 before a decision such as pruning or adopting a rewrite.

Every score comes with a 95% range. If it's wide (say 40%–100%), you need more trials before reading anything into a change. `compare`, `gate`, `prune` and `improve` all say "within chance" when a difference could be luck.

## Benchmarking a whole agent

To benchmark an agent itself (not one skill), give the suite an `agent` subject and define it in the config:

```json
"agents": {
  "coding-agent": { "adapter": "claude-code", "model": "sonnet" },
  "codex":        { "adapter": "command", "command": "codex exec --full-auto {{prompt}}" }
}
```

```sh
evalkeeper run --subject coding-agent --agent coding-agent --record --label "sonnet"
evalkeeper run --subject coding-agent --agent codex        --record --label "codex"
evalkeeper compare
```

`--agent` runs any suite on another agent, and `--model` on another model, so the same questions benchmark different setups. A `command` agent gets the prompt as `{{prompt}}` (shell-quoted) or on stdin, runs in the trial's workspace, and its stdout is the answer. To detect skill use in a non-Claude agent, give `usedPatterns` (name → regex on its output), or print JSON with `text` and `skillsUsed`.
