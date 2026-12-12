---
name: omp-review
description: "Have OMP (Oh My Pi) review this on a chosen model, as a second opinion from outside the Claude family. Use when the user says \"have OMP on <model> review this\", \"ask OMP\", \"get OMP's opinion\", \"second opinion from <model>\", or otherwise names a non-Anthropic model/provider to review the current change, plan, or answer. Runs OMP headless and read-only."
allowed-tools: Bash(node:*), Read, Grep, Glob
---

# OMP cross-model review

OMP is a separate coding agent (`omp`, the Oh My Pi CLI) with its own models and its own
API logins. This skill runs it headless, read-only, and hands back its review.

## Command

```bash
node "<skill_dir>/omp-review.mjs" --model <model> [--diff] [--thinking high] <<'BRIEF'
<the review brief>
BRIEF
```

Resolve `<skill_dir>` to the directory holding this SKILL.md: `~/.claude/skills/omp-review` after the script install, or the plugin's skills folder when installed from the marketplace.

## Choosing the model

The user usually names it: "on grok", "on Kimi K2", "on <model>". Pass it as OMP names it —
fuzzy is fine (`grok-4.6`, `xai-oauth/grok-4.6`). Run `omp models` (plain `Bash`) to list what
this machine is actually logged in to; do not invent ids from memory. If no model is named,
omit `--model` and the script uses `$OMP_REVIEW_MODEL`.

## Writing the brief

The reviewer can read files, grep, and glob, and nothing else — no bash, no tests, no writes.
So the brief must carry everything it cannot fetch itself:

- what to review and why now (the user's concern, the change, the question);
- the files or areas to read, by path, with line ranges when you know them;
- for diffs, pass `--diff` and it attaches `git diff HEAD`; untracked files are not in it, so
  list them by path;
- what "good" means here (correctness, API design, security, test coverage), if the user cares.

Keep the brief short and specific. Do not paste file contents the reviewer can read itself.

## Reporting back

Lead with the reviewer's findings, marked as OMP's (say which model). Then reconcile: where you
agree, where you disagree, and what you would do. Do not silently adopt its advice, and do not
defend your own code; the value is the disagreement. If it found nothing, say that plainly.
