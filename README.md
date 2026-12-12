# OhmyPi-Claude-Peer

[![Buy me a coffee at ko-fi.com](https://ko-fi.com/img/githubbutton_sm.svg)](https://ko-fi.com/distantsoil)

Ask OMP (Oh My Pi) and Claude Code to review each other's work, using the subscriptions you already pay for.

In Claude Code:

```
Have OMP on grok-4.6 review this.
```

The `omp-review` skill runs `omp -p` with only read, grep, and glob, then reports what it found, so you get a second opinion from outside the Claude family.

In OMP:

```
Have Claude on Sonnet review this.
```

The `ask_claude` tool runs `claude -p` the same way and returns the answer.

Both sides shell out to the other CLI's headless mode, so nothing else gets installed.

If you use [pi-claude-bridge](https://github.com/elidickinson/pi-claude-bridge): its AskClaude tool is the OMP-to-Claude half of this, for pi. This repo adds the Claude-to-OMP direction and ports that tool to OMP.

## Install

```sh
git clone https://github.com/distantsoil/OhmyPi-Claude-Peer
node OhmyPi-Claude-Peer/install.mjs
```

`node install.mjs --dry-run` prints the paths without touching anything. `--no-permissions` skips the settings change.

The installer writes two things:

| Path | What it is |
| --- | --- |
| `~/.claude/skills/omp-review/` | Claude Code skill and its runner |
| `~/.omp/agent/extensions/ask-claude.ts` | OMP tool `ask_claude` |

and adds `Skill(omp-review)` and `Bash(node:*)` to `permissions.allow` in `~/.claude/settings.json`. The second lets the skill start its runner; skip it and Claude asks once at first use. If that file contains comments, the installer leaves it alone and prints the two lines to add by hand, because rewriting it would drop the comments.

Before you start: `claude auth login` needs to have run once, and OMP needs at least one provider logged in (`omp models` shows what is available). Then restart OMP and run `/reload` in Claude Code.

## Claude Code to OMP

Plain language is enough. The skill matches phrasings like "have OMP on <model> review this" or "get a second opinion from <model>".

```
Have OMP on grok-4.6 review the parser change.
```

The skill runs:

```sh
node ~/.claude/skills/omp-review/omp-review.mjs --model grok-4.6 --diff <<'BRIEF'
Review src/parse.ts; the change is in the diff. Focus on the error path.
BRIEF
```

Flags:

| Flag | Effect |
| --- | --- |
| `--model` | OMP model; falls back to `OMP_REVIEW_MODEL` |
| `--cwd` | Directory to review; default is the current one |
| `--diff` | Attach `git diff HEAD` to the brief |
| `--thinking` | `low`, `medium`, `high`, `xhigh`, or `max` |
| `--timeout` | Seconds before the run is killed (default 900) |
| `--verbose` | Echo OMP's progress output |
| `--dry-run` | Print the command and prompt size, run nothing |

The brief goes to OMP on stdin, so a large diff never hits the Windows command-line limit. Model names are OMP's own: fuzzy (`grok-4.6`) or exact (`xai-oauth/grok-4.6`). `omp models` lists what this machine can reach.

## OMP to Claude Code

OMP calls `ask_claude` when the user asks for a Claude opinion:

```
Have Claude on Sonnet review the retry logic in src/net.ts.
```

| Parameter | Effect |
| --- | --- |
| `prompt` | The question or review brief |
| `model` | `sonnet` (default), `opus`, `haiku`, or a full id |
| `mode` | `read` (default), `none`, or `full` |
| `thinking` | `low`, `medium`, `high`, `xhigh`, or `max`, passed as `--effort` |
| `include_diff` | Attach `git diff HEAD` from `cwd` |
| `cwd` | Working directory for Claude |
| `timeout` | Seconds before the run is killed (default 900) |

Claude Code writes a JSON result to stdout. The tool returns the `result` text and records cost, duration, and turn count in the tool details.

## What the reviewer can and cannot do

Both directions are read-only by default, and the limit is enforced by the harness rather than requested in the prompt:

| | Claude as reviewer (`ask_claude`) | OMP as reviewer (`omp-review`) |
| --- | --- | --- |
| Tools loaded | `Read,Grep,Glob` | `read,grep,glob` |
| Write and edit tools | not loaded; calls fail with "No such tool available" | not loaded |
| Bash | not loaded; would need approval, and print mode has no one to ask | not loaded; `--approval-mode always-ask` denies anything that needs approval |
| Repo hooks and config | `--setting-sources user` and `--strict-mcp-config` keep a project's `.claude/` hooks and MCP servers out | OMP's normal discovery applies |

The `full` mode on `ask_claude` is the exception. It loads Claude's default tools with `--permission-mode bypassPermissions`, so it can edit files and run bash. Use it only when the user asked for changes, and remember that OMP shows nothing until Claude returns.

Both wrappers drop inherited `CLAUDE*` and `PI_CODING_AGENT` variables so a nested run does not pick up the parent session.

Neither reviewer can run tests or `git`. Anything they need has to be in the prompt or readable as a file. `--diff` and `include_diff` cover tracked changes; untracked files never appear in a diff, so name them by path.

## Configuration

| Variable | Effect |
| --- | --- |
| `OMP_BIN` | Path to `omp` when it is not on PATH |
| `OMP_REVIEW_MODEL` | Default model for the Claude Code skill |
| `CLAUDE_BIN` | Path to `claude` when it is not on PATH |
| `CLAUDE_CONFIG_DIR`, `PI_CODING_AGENT_DIR` | Install roots, if you do not use the defaults |

## Remove

```sh
rm -rf ~/.claude/skills/omp-review ~/.omp/agent/extensions/ask-claude.ts
```

Then delete `"Skill(omp-review)"` and `"Bash(node:*)"` from `permissions.allow` in `~/.claude/settings.json`.

## Layout

```
claude/omp-review/SKILL.md        skill text that tells Claude when and how to call OMP
claude/omp-review/omp-review.mjs  runner: builds the brief, spawns omp, prints the answer
omp/ask-claude.ts                 OMP extension that registers ask_claude
install.mjs                       copies both into place
```

## License

Copyright (C) 2026 distantsoil. GPLv3, the full text in [LICENSE](LICENSE); [NOTICE](NOTICE) carries the copyright and warranty statement. It is a copyleft license: if you distribute a modified copy, that copy has to stay GPLv3, keep the copyright notice, and carry its source. Running it locally, or forking it on GitHub without shipping binaries, puts no extra obligation on you.
