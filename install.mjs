#!/usr/bin/env node
// Install the OMP half of the bridge, and optionally the Claude Code half:
//   ~/.omp/agent/extensions/ask-claude.ts   ask_claude tool that runs `claude -p` read-only
//   ~/.claude/skills/omp-review/            skill + runner that calls OMP read-only (script install only)
//
// The Claude Code half can also be installed as a plugin:
//   /plugin install omp-review --marketplace distantsoil/OhmyPi-Claude-Peer
// Then use --omp-only here so no second copy of the skill lands in ~/.claude.
//
// Usage: node install.mjs [--omp-only] [--dry-run] [--no-permissions] [--agent-dir DIR] [--claude-dir DIR]

import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const argv = process.argv.slice(2)
const dryRun = argv.includes("--dry-run")
const ompOnly = argv.includes("--omp-only")
const noPermissions = ompOnly || argv.includes("--no-permissions")
const agentDir = valueOf("--agent-dir") || process.env.PI_CODING_AGENT_DIR || join(homedir(), ".omp", "agent")
const claudeDir = valueOf("--claude-dir") || process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude")

function valueOf(flag) {
  const index = argv.indexOf(flag)
  return index === -1 ? undefined : argv[index + 1]
}

function step(message) {
  process.stdout.write(`${dryRun ? "would " : ""}${message}\n`)
}

const skillSource = join(here, "claude", "skills", "omp-review")
const skillDir = join(claudeDir, "skills", "omp-review")
const extensionPath = join(agentDir, "extensions", "ask-claude.ts")

step(`copy omp/ask-claude.ts -> ${extensionPath}`)
if (!ompOnly) {
  step(`copy claude/skills/omp-review/ -> ${skillDir}`)
  if (noPermissions) step(`leave ${join(claudeDir, "settings.json")} alone (--no-permissions)`)
  else step(`allow "Skill(omp-review)" and "Bash(node:*)" in ${join(claudeDir, "settings.json")}`)
}

if (dryRun) process.exit(0)

mkdirSync(dirname(extensionPath), { recursive: true })
cpSync(join(here, "omp", "ask-claude.ts"), extensionPath, { force: true })

function allowPermissions() {
  const settingsPath = join(claudeDir, "settings.json")
  const wanted = ["Skill(omp-review)", "Bash(node:*)"]
  if (!existsSync(settingsPath)) {
    writeFileSync(settingsPath, `${JSON.stringify({ permissions: { allow: wanted } }, null, 2)}\n`)
    process.stdout.write(`created ${settingsPath}\n`)
    return
  }
  const raw = readFileSync(settingsPath, "utf8")
  let settings
  try {
    settings = JSON.parse(raw)
  } catch {
    process.stderr.write(
      `! ${settingsPath} is not plain JSON (comments or JSONC). Add these to permissions.allow by hand:\n` +
        wanted.map((entry) => `    "${entry}"`).join("\n") +
        "\n",
    )
    process.exitCode = 1
    return
  }
  settings.permissions ??= {}
  const allow = (settings.permissions.allow ??= [])
  const added = wanted.filter((entry) => !allow.includes(entry))
  if (!added.length) {
    process.stdout.write(`permissions already allowed in ${settingsPath}\n`)
    return
  }
  allow.push(...added)
  writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`)
  process.stdout.write(`added ${added.join(", ")} to ${settingsPath}\n`)
}

if (!ompOnly) {
  mkdirSync(skillDir, { recursive: true })
  cpSync(skillSource, skillDir, { recursive: true, force: true })
  if (!noPermissions) allowPermissions()
}

process.stdout.write(
  "\nInstalled. Next:\n" +
    (ompOnly ? "" : "  1. Claude Code: run /reload (or restart), then \"Have OMP on grok-4.6 review this\".\n") +
    `  ${ompOnly ? "1" : "2"}. OMP: the ask_claude tool loads from ${resolve(extensionPath)}; ask "Have Claude on Sonnet review this".\n` +
    "  Logged out of Claude Code? Run `claude auth login`. No OMP models? Run `omp models` / `omp login`.\n",
)
