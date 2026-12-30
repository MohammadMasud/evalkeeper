# Running evalkeeper in CI

Two workflows cover the loop: a **gate** on pull requests that change the agent setup, and a **weekly maintenance** run that records the trend and reports pruning candidates. Copy them from [`examples/ci/`](../examples/ci/).

## Credentials

The Claude Code adapter needs Claude Code installed and signed in on the runner:

```yaml
- run: npm install -g @anthropic-ai/claude-code
```

and one secret, either:

- `ANTHROPIC_API_KEY`: a Claude Console API key, billed per use (the usual choice for CI), or
- `CLAUDE_CODE_OAUTH_TOKEN`: a token from `claude setup-token`, which uses a Claude subscription's limits.

Treat either like a password: repository secret, never in logs.

## 1. Gate pull requests

`examples/ci/evalkeeper-pr.yml` runs when a PR touches `.claude/`, `CLAUDE.md` or `evals/`:

1. `evalkeeper lint` (no model; fails on errors such as a suite for a deleted skill),
2. `evalkeeper run --repeats 3`,
3. `evalkeeper gate`: compares with the committed `evals/baseline.json` and fails only on regressions that are more than chance. The result table goes to the job summary.

Keep the baseline current: after merging a change that you accept, save a fresh one from a full run (`evalkeeper run && evalkeeper baseline`) and commit it.

## 2. Weekly maintenance

`examples/ci/evalkeeper-weekly.yml` runs on a schedule:

1. `evalkeeper run --ablation --record --label weekly` (one run serves both the trend and pruning),
2. `evalkeeper prune --from latest`, the no-op, harmful, failing and dead report,
3. `evalkeeper report`: the HTML trend page, uploaded as an artifact,
4. opens a pull request with the new `evals/history.jsonl` line, so the trend is in git.

It never prunes or rewrites skills by itself: those are decisions for a person, made in a PR (`prune --apply`, `improve --apply`).

## Cost control

- Run the gate only on PRs that touch the agent setup (the `paths:` filter).
- Use a cheaper model for day-to-day gating (`--model haiku`) and the full model weekly.
- `--max-cost <usd>` stops a run when its estimated cost passes the limit; a stopped run is marked partial and won't be recorded or gated.
