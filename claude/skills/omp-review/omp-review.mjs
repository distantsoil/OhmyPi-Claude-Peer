#!/usr/bin/env node
// Run an OMP (Oh My Pi) review on a chosen model, read-only, and print its answer.
//
//   node omp-review.mjs --model grok-4.6 --diff <<'BRIEF'
//   Review src/parse.ts for off-by-one errors.
//   BRIEF
//
// The reviewer gets OMP's read/grep/glob tools only. Writes, edits and bash are
// impossible: the write tools are never loaded, and --approval-mode always-ask
// denies anything that would need approval when no interactive UI exists.

import { spawn, spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

const DEFAULT_TIMEOUT_S = 900
const READ_TOOLS = "read,grep,glob"
const MAX_DIFF_BYTES = 32 * 1024 * 1024

/** Print to stderr and stop. No stdout has been written yet, so exit is safe here. */
function die(message) {
  process.stderr.write(`omp-review: ${message}\n`)
  process.exit(2)
}

/** `git diff HEAD`, or an explanation of why there is none. */
function gitDiff(dir) {
  const result = spawnSync("git", ["-C", dir, "diff", "HEAD"], {
    encoding: "utf8",
    maxBuffer: MAX_DIFF_BYTES,
    windowsHide: true,
  })
  if (result.error) return `(git could not run: ${result.error.message})`
  if (result.status !== 0) return `(git diff failed with code ${result.status}: ${(result.stderr || "").trim().slice(0, 500)})`
  if (result.stdout.length >= MAX_DIFF_BYTES) return "(git diff exceeded the 32 MB limit and was dropped)"
  return result.stdout.trim() || "(no tracked changes; untracked files are not included)"
}

function diffSection(diff, cwd) {
  const body = diff.startsWith("(") ? diff : `\`\`\`diff\n${diff}\n\`\`\``
  return `\n\n## Current change (git diff HEAD in ${cwd})\n\n${body}\n`
}

function parseArgs(argv) {
  const flags = {}
  const words = []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === "--") {
      words.push(...argv.slice(i + 1))
      break
    }
    if (!arg.startsWith("--")) {
      words.push(arg)
      continue
    }
    const eq = arg.indexOf("=")
    const name = (eq === -1 ? arg.slice(2) : arg.slice(2, eq)).toLowerCase()
    if (name === "diff" || name === "verbose" || name === "dry-run" || name === "help") {
      flags[name] = true
      continue
    }
    if (eq !== -1) {
      const assigned = arg.slice(eq + 1)
      if (!assigned) die(`--${name} needs a value`)
      flags[name] = assigned
      continue
    }
    const value = argv[i + 1]
    if (value === undefined) die(`--${name} needs a value`)
    // A flag after --name means the value was forgotten; never take "" silently.
    if (value.startsWith("--")) die(`--${name} needs a value`)
    flags[name] = value
    i++
  }
  return { flags, words }
}

const USAGE =
  "usage: omp-review --model <model> [--cwd DIR] [--thinking LEVEL] [--diff] [--timeout SECONDS] [--verbose] [BRIEF...]\n" +
  "       BRIEF also reads from stdin when no words are given.\n"

function main() {
  const { flags, words } = parseArgs(process.argv.slice(2))

  if (flags.help) {
    process.stdout.write(USAGE)
    return
  }

  const model = flags.model || process.env.OMP_REVIEW_MODEL
  if (!model) die("set --model (e.g. --model grok-4.6) or OMP_REVIEW_MODEL")

  const cwd = resolve(flags.cwd || process.cwd())
  const timeoutS = flags.timeout ? Number(flags.timeout) : DEFAULT_TIMEOUT_S
  if (!Number.isFinite(timeoutS) || timeoutS <= 0) die("--timeout must be a positive number of seconds")

  let brief = words.join(" ").trim()
  if (!brief) {
    if (process.stdin.isTTY) die("no brief: pass it as arguments or on stdin")
    try {
      brief = readFileSync(0, "utf8").trim()
    } catch (err) {
      die(`could not read the brief from stdin: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  if (!brief) die("the brief is empty")
  if (flags.diff) brief += diffSection(gitDiff(cwd), cwd)

  const prompt =
    brief +
    "\n\n---\n" +
    "You are reviewing work done by another coding agent on the user's machine. " +
    "You are read-only: you can read, grep and glob files, but you cannot run commands or change anything. " +
    "Read whatever you need before answering. Report concrete findings with file:line references, " +
    "rank them by severity, and say plainly when something is fine. Do not restate the code back.\n"

  // No positional prompt: OMP reads it from stdin, which keeps large diffs off the
  // command line (Windows caps one at ~32K characters).
  const ompArgs = [
    "-p",
    "--no-session",
    "--model",
    model,
    "--cwd",
    cwd,
    "--tools",
    READ_TOOLS,
    "--approval-mode",
    "always-ask",
  ]
  if (flags.thinking) ompArgs.push("--thinking", flags.thinking)

  if (flags["dry-run"]) {
    process.stdout.write(`omp ${ompArgs.join(" ")} <prompt ${prompt.length} chars on stdin>\n`)
    return
  }

  const env = { ...process.env }
  for (const name of [
    "CLAUDECODE",
    "CLAUDE_CODE_CHILD_SESSION",
    "CLAUDE_CODE_SESSION_ID",
    "CLAUDE_CODE_ENTRYPOINT",
    "CLAUDE_CODE_INVOKED_SKILLS",
    "CLAUDE_ENV_FILE",
    "CLAUDE_EFFORT",
    "CLAUDE_PID",
    "PI_CODING_AGENT",
  ]) {
    delete env[name]
  }

  const child = spawn(process.env.OMP_BIN || "omp", ompArgs, {
    cwd,
    env,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  })
  child.stdin.on("error", () => {
    // OMP can exit before reading its prompt; that surfaces on "close".
  })
  child.stdin.end(prompt)

  let stdout = ""
  let stderr = ""
  let timedOut = false
  child.stdout.setEncoding("utf8")
  child.stderr.setEncoding("utf8")
  child.stdout.on("data", (data) => (stdout += data))
  child.stderr.on("data", (data) => {
    stderr += data
    if (flags.verbose) process.stderr.write(data)
  })

  const timer = setTimeout(() => {
    timedOut = true
    killTree(child)
  }, timeoutS * 1000)

  child.on("error", (err) => {
    clearTimeout(timer)
    die(
      err.code === "ENOENT"
        ? "the omp executable was not found. Add omp to PATH or set OMP_BIN."
        : `could not start omp: ${err.message}`,
    )
  })

  child.on("close", (code) => {
    clearTimeout(timer)
    if (timedOut) die(`omp did not finish within ${timeoutS}s`)
    if (code === 0) {
      process.stdout.write(stdout.trim() + "\n")
      return
    }
    const detail = stderr.trim() || stdout.trim()
    die(`omp exited with code ${code}${detail ? `:\n${detail.slice(-2000)}` : ""}`)
  })
}

function killTree(proc) {
  if (process.platform !== "win32") {
    proc.kill("SIGKILL")
    return
  }
  const killer = spawn("taskkill", ["/pid", String(proc.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true })
  killer.on("error", () => proc.kill("SIGKILL"))
}

main()
